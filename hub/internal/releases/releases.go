// Package releases runs Helm as the caller. Every call to the API server
// impersonates the user the front proxy authenticated, so a release can
// only do what that user's own roles allow: the hub adds no right.
package releases

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage/driver"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apiserver/pkg/authentication/user"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
	"k8s.io/klog/v2"
	"sigs.k8s.io/yaml"
)

// Resource is the resource named in errors.
var Resource = schema.GroupResource{Group: "hub.galleria.magesgate.com", Resource: "releases"}

// Engine runs Helm.
type Engine struct {
	Config *rest.Config
	// denied remembers until when a user is not asked about a namespace again.
	denied sync.Map
}

// As returns a REST config that acts as u.
func As(base *rest.Config, u user.Info) (*rest.Config, error) {
	if u == nil || u.GetName() == "" {
		return nil, errors.New("no caller to act as")
	}
	c := rest.CopyConfig(base)
	c.Impersonate = rest.ImpersonationConfig{UserName: u.GetName(), UID: u.GetUID(), Groups: u.GetGroups(), Extra: u.GetExtra()}
	// Each part is a separate permission of the hub's account. The extras
	// (a token's id, the pod it came from) decide nothing in RBAC.
	c.Impersonate.Extra = nil
	c.Impersonate.UID = ""
	return c, nil
}

func (e *Engine) action(u user.Info, namespace string) (*action.Configuration, error) {
	c, err := As(e.Config, u)
	if err != nil {
		return nil, err
	}
	c.QPS, c.Burst = 50, 100
	cfg := &action.Configuration{}
	if err := cfg.Init(&getter{config: c, namespace: namespace}, namespace, "secrets", func(string, ...any) {}); err != nil {
		return nil, err
	}
	return cfg, nil
}

// Summary is a release in a list.
type Summary struct {
	Name         string `json:"name"`
	Namespace    string `json:"namespace"`
	Revision     int    `json:"revision"`
	Status       string `json:"status"`
	Chart        string `json:"chart"`
	ChartVersion string `json:"chartVersion"`
	AppVersion   string `json:"appVersion,omitempty"`
	Icon         string `json:"icon,omitempty"`
	Home         string `json:"home,omitempty"`
	Updated      string `json:"updated,omitempty"`
	Description  string `json:"description,omitempty"`
	// Repo and Source are what Galleria recorded at install.
	Repo   string `json:"repo,omitempty"`
	Source string `json:"source,omitempty"`
}

// Detail is one release.
type Detail struct {
	Summary
	// Values are the user's; AllValues adds the chart's defaults.
	Values    string `json:"values"`
	AllValues string `json:"allValues"`
	Manifest  string `json:"manifest"`
	Notes     string `json:"notes,omitempty"`
}

// The labels Galleria puts on a release's record.
const (
	LabelRepo   = "galleria.magesgate.com/repo"
	LabelSource = "galleria.magesgate.com/source"
)

func summary(r *release.Release) Summary {
	s := Summary{Name: r.Name, Namespace: r.Namespace, Revision: r.Version, Source: r.Labels[LabelSource]}
	if r.Info != nil {
		s.Status, s.Description = r.Info.Status.String(), r.Info.Description
		if !r.Info.LastDeployed.IsZero() {
			s.Updated = r.Info.LastDeployed.UTC().Format(time.RFC3339)
		}
	}
	if r.Chart != nil && r.Chart.Metadata != nil {
		m := r.Chart.Metadata
		s.Chart, s.ChartVersion, s.AppVersion, s.Icon, s.Home = m.Name, m.Version, m.AppVersion, m.Icon, m.Home
		s.Repo = m.Annotations[LabelRepo]
	}
	return s
}

// List lists the releases of a namespace, or of all when it is empty.
func (e *Engine) List(u user.Info, namespace string) ([]Summary, error) {
	cfg, err := e.action(u, namespace)
	if err != nil {
		return nil, err
	}
	l := action.NewList(cfg)
	l.All, l.AllNamespaces = true, namespace == ""
	l.SetStateMask()
	rs, err := l.Run()
	if err != nil {
		return nil, err
	}
	out := make([]Summary, 0, len(rs))
	for _, r := range rs {
		out = append(out, summary(r))
	}
	byName(out)
	return out, nil
}

// maxNamespaces is how many namespaces ListAllowed looks in, one by one.
const maxNamespaces = 200

// ListAllowed lists the releases of every namespace. A user who may not read
// them all gets those of the namespaces they may read, and partial is true.
func (e *Engine) ListAllowed(ctx context.Context, u user.Info) (out []Summary, partial bool, err error) {
	out, err = e.List(u, "")
	if err == nil || !apierrors.IsForbidden(cause(err)) {
		return out, false, err
	}
	c, cerr := As(e.Config, u)
	if cerr != nil {
		return nil, false, cerr
	}
	cs, cerr := kubernetes.NewForConfig(c)
	if cerr != nil {
		return nil, false, cerr
	}
	var names []string
	opts := metav1.ListOptions{Limit: 500}
	for {
		nss, cerr := cs.CoreV1().Namespaces().List(ctx, opts)
		if cerr != nil {
			return nil, false, cerr
		}
		for _, n := range nss.Items {
			names = append(names, n.Name)
		}
		if opts.Continue = nss.Continue; opts.Continue == "" || len(names) >= maxNamespaces {
			break
		}
	}
	if len(names) > maxNamespaces {
		names = names[:maxNamespaces]
	}
	e.forget()
	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)
	slots := make(chan struct{}, 8)
	out = []Summary{}
	who := u.GetName() + "\x00" + strings.Join(u.GetGroups(), "\x00") + "\x00"
	for _, n := range names {
		if t, ok := e.denied.Load(who + n); ok {
			if time.Now().Before(t.(time.Time)) {
				continue
			}
			e.denied.Delete(who + n)
		}
		wg.Add(1)
		slots <- struct{}{}
		go func(ns string) {
			defer func() { <-slots; wg.Done() }()
			l, err := e.List(u, ns)
			if err != nil {
				if apierrors.IsForbidden(cause(err)) {
					// Not a namespace of theirs: the list is polled, so ask again in a minute.
					e.denied.Store(who+ns, time.Now().Add(time.Minute))
				} else {
					klog.V(2).InfoS("Listing releases", "namespace", ns, "err", err)
				}
				return
			}
			mu.Lock()
			out = append(out, l...)
			mu.Unlock()
		}(n)
	}
	wg.Wait()
	byName(out)
	return out, true, nil
}

// forget drops the refusals that expired, so the map does not grow with
// every user and namespace ever seen.
func (e *Engine) forget() {
	now := time.Now()
	e.denied.Range(func(k, v any) bool {
		if now.After(v.(time.Time)) {
			e.denied.Delete(k)
		}
		return true
	})
}

// cause unwraps to the API server's own answer: Helm wraps it with words.
func cause(err error) error {
	var s apierrors.APIStatus
	if errors.As(err, &s) {
		if e, ok := s.(error); ok {
			return e
		}
	}
	return err
}

func byName(out []Summary) {
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
}

// Get reads a release; revision 0 is the newest.
func (e *Engine) Get(u user.Info, namespace, name string, revision int) (*Detail, error) {
	cfg, err := e.action(u, namespace)
	if err != nil {
		return nil, err
	}
	g := action.NewGet(cfg)
	g.Version = revision
	r, err := g.Run(name)
	if err != nil {
		return nil, asStatus(err, name)
	}
	return detail(r)
}

func detail(r *release.Release) (*Detail, error) {
	d := &Detail{Summary: summary(r), Manifest: r.Manifest}
	if r.Info != nil {
		d.Notes = r.Info.Notes
	}
	config := r.Config
	if config == nil {
		config = map[string]any{}
	}
	b, err := yaml.Marshal(config)
	if err != nil {
		return nil, err
	}
	d.Values = string(b)
	if r.Chart != nil {
		all, err := chartutil.CoalesceValues(r.Chart, config)
		if err != nil {
			return nil, err
		}
		if b, err = yaml.Marshal(all.AsMap()); err != nil {
			return nil, err
		}
		d.AllValues = string(b)
	}
	return d, nil
}

// History lists a release's revisions, newest first.
func (e *Engine) History(u user.Info, namespace, name string) ([]Summary, error) {
	cfg, err := e.action(u, namespace)
	if err != nil {
		return nil, err
	}
	h := action.NewHistory(cfg)
	rs, err := h.Run(name)
	if err != nil {
		return nil, asStatus(err, name)
	}
	out := make([]Summary, 0, len(rs))
	for _, r := range rs {
		out = append(out, summary(r))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Revision > out[j].Revision })
	return out, nil
}

// Change is an install or an upgrade.
type Change struct {
	Name            string
	Namespace       string
	Values          map[string]any
	Repo            string
	Source          string
	CreateNamespace bool
	SkipCRDs        bool
	DryRun          bool
	Description     string
}

func (c Change) labels() map[string]string {
	if c.Source == "" {
		return nil
	}
	return map[string]string{LabelSource: c.Source}
}

func (c Change) mark(ch *chart.Chart) {
	if c.Repo == "" {
		return
	}
	// The repository a chart came from is not in Helm's record: kept in the
	// recorded chart's annotations, so that updates can be found later.
	if ch.Metadata.Annotations == nil {
		ch.Metadata.Annotations = map[string]string{}
	}
	ch.Metadata.Annotations[LabelRepo] = c.Repo
}

// Install installs a chart. It does not wait for the pods: the store
// follows them.
func (e *Engine) Install(ctx context.Context, u user.Info, ch *chart.Chart, c Change) (*Detail, error) {
	cfg, err := e.action(u, c.Namespace)
	if err != nil {
		return nil, err
	}
	in := action.NewInstall(cfg)
	in.ReleaseName, in.Namespace, in.CreateNamespace, in.SkipCRDs = c.Name, c.Namespace, c.CreateNamespace, c.SkipCRDs
	in.Labels, in.Description, in.Timeout = c.labels(), c.Description, 50*time.Second
	if c.DryRun {
		in.DryRun, in.DryRunOption, in.HideSecret = true, "server", true
		in.CreateNamespace = false
	}
	if err := runnable(ch); err != nil {
		return nil, err
	}
	c.mark(ch)
	r, err := in.RunWithContext(ctx, ch, c.Values)
	if err != nil {
		return nil, asStatus(err, c.Name)
	}
	return detail(r)
}

// Upgrade changes a release's chart or values.
func (e *Engine) Upgrade(ctx context.Context, u user.Info, ch *chart.Chart, c Change) (*Detail, error) {
	cfg, err := e.action(u, c.Namespace)
	if err != nil {
		return nil, err
	}
	up := action.NewUpgrade(cfg)
	up.Namespace, up.SkipCRDs, up.ResetValues, up.MaxHistory = c.Namespace, c.SkipCRDs, true, 10
	up.Labels, up.Description, up.Timeout = c.labels(), c.Description, 50*time.Second
	if c.DryRun {
		up.DryRun, up.DryRunOption, up.HideSecret = true, "server", true
	}
	if err := runnable(ch); err != nil {
		return nil, err
	}
	c.mark(ch)
	r, err := up.RunWithContext(ctx, c.Name, ch, c.Values)
	if err != nil {
		return nil, asStatus(err, c.Name)
	}
	return detail(r)
}

// CurrentChart is the chart a release runs, to change only its values.
func (e *Engine) CurrentChart(u user.Info, namespace, name string) (*chart.Chart, error) {
	cfg, err := e.action(u, namespace)
	if err != nil {
		return nil, err
	}
	r, err := action.NewGet(cfg).Run(name)
	if err != nil {
		return nil, asStatus(err, name)
	}
	if r.Chart == nil {
		return nil, fmt.Errorf("the record of %s holds no chart", name)
	}
	return r.Chart, nil
}

// Rollback returns a release to a revision.
func (e *Engine) Rollback(u user.Info, namespace, name string, revision int) error {
	cfg, err := e.action(u, namespace)
	if err != nil {
		return err
	}
	rb := action.NewRollback(cfg)
	rb.Version, rb.MaxHistory, rb.Timeout = revision, 10, 50*time.Second
	return asStatus(rb.Run(name), name)
}

// Uninstall removes a release and what it made. keepResources forgets the
// record only, for a release that Argo CD took over.
func (e *Engine) Uninstall(u user.Info, namespace, name string, keepResources bool) (string, error) {
	cfg, err := e.action(u, namespace)
	if err != nil {
		return "", err
	}
	if keepResources {
		rs, err := cfg.Releases.History(name)
		if err != nil {
			return "", asStatus(err, name)
		}
		for _, r := range rs {
			if _, err := cfg.Releases.Delete(r.Name, r.Version); err != nil {
				return "", asStatus(err, name)
			}
		}
		return fmt.Sprintf("forgot %d revisions; every resource stays", len(rs)), nil
	}
	un := action.NewUninstall(cfg)
	un.Timeout = 50 * time.Second
	res, err := un.Run(name)
	if err != nil {
		return "", asStatus(err, name)
	}
	return res.Info, nil
}

func runnable(ch *chart.Chart) error {
	if ch.Metadata.Type == "library" {
		return errors.New("this is a library chart: other charts use it, it cannot be installed")
	}
	if missing := action.CheckDependencies(ch, ch.Metadata.Dependencies); missing != nil {
		return fmt.Errorf("the chart was published without its dependencies: %w", missing)
	}
	return nil
}

func asStatus(err error, name string) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, driver.ErrReleaseNotFound) || errors.Is(err, driver.ErrNoDeployedReleases) {
		return apierrors.NewNotFound(Resource, name)
	}
	return err
}

// getter gives Helm clients of one config.
type getter struct {
	config    *rest.Config
	namespace string
	disc      discovery.CachedDiscoveryInterface
}

func (g *getter) ToRESTConfig() (*rest.Config, error) { return rest.CopyConfig(g.config), nil }

func (g *getter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) {
	if g.disc == nil {
		d, err := discovery.NewDiscoveryClientForConfig(g.config)
		if err != nil {
			return nil, err
		}
		g.disc = memory.NewMemCacheClient(d)
	}
	return g.disc, nil
}

func (g *getter) ToRESTMapper() (meta.RESTMapper, error) {
	d, err := g.ToDiscoveryClient()
	if err != nil {
		return nil, err
	}
	m := restmapper.NewDeferredDiscoveryRESTMapper(d)
	return restmapper.NewShortcutExpander(m, d, nil), nil
}

func (g *getter) ToRawKubeConfigLoader() clientcmd.ClientConfig {
	return clientcmd.NewDefaultClientConfig(*clientcmdapi.NewConfig(),
		&clientcmd.ConfigOverrides{Context: clientcmdapi.Context{Namespace: g.namespace}})
}
