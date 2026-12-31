// Package releases runs Helm as the caller. Every call to the API server
// impersonates the user the front proxy authenticated, so a release can
// only do what that user's own roles allow: the hub adds no right.
package releases

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/kube"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/releaseutil"
	"helm.sh/helm/v3/pkg/storage/driver"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apiserver/pkg/authentication/user"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/dynamic"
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

var applications = schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}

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
// follows them. Objects something else manages are not taken over.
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
	// A name used before, its record forgotten: Helm would take the objects back.
	g := newGuard(cfg, c.Namespace, c.Name, installed)
	in.PostRenderer = g
	c.mark(ch)
	r, err := in.RunWithContext(ctx, ch, c.Values)
	if g.refused != nil {
		return nil, g.refused
	}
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
	now, err := current(cfg, c.Name)
	if err != nil {
		return nil, err
	}
	if err := newGuard(cfg, c.Namespace, c.Name, upgraded).recorded(now...); err != nil {
		return nil, err
	}
	// What the new chart adds may be somebody's too.
	g := newGuard(cfg, c.Namespace, c.Name, upgraded)
	up.PostRenderer = g
	c.mark(ch)
	r, err := up.RunWithContext(ctx, c.Name, ch, c.Values)
	if g.refused != nil {
		return nil, g.refused
	}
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
	now, err := current(cfg, name)
	if err != nil {
		return err
	}
	to, err := cfg.Releases.Get(name, revision)
	if err != nil {
		return asStatus(err, name)
	}
	if err := newGuard(cfg, namespace, name, rolledBack).recorded(now...); err != nil {
		return err
	}
	// What only the older revision has may be somebody's by now.
	g := newGuard(cfg, namespace, name, rolledBack)
	g.adds = true
	if err := g.recorded(to.Manifest); err != nil {
		return err
	}
	rb := action.NewRollback(cfg)
	rb.Version, rb.MaxHistory, rb.Timeout = revision, 10, 50*time.Second
	return asStatus(rb.Run(name), name)
}

// Uninstall removes a release and what it made. keepResources forgets the
// record only, for a release that Argo CD took over; without it, a release
// whose objects something else manages is refused.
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
	now, err := current(cfg, name)
	if err != nil {
		return "", err
	}
	g := newGuard(cfg, namespace, name, uninstalled)
	if err := g.recorded(now...); err != nil {
		return "", err
	}
	un := action.NewUninstall(cfg)
	un.Timeout = 50 * time.Second
	res, err := un.Run(name)
	if err != nil {
		return "", asStatus(err, name)
	}
	if g.unseen {
		klog.InfoS("Removed a release without knowing whether Argo CD deploys it: its user may not list Applications", "user", u.GetName(), "release", namespace+"/"+name)
		return strings.TrimSpace(res.Info + "\n" + unseen), nil
	}
	return res.Info, nil
}

// guard stops a change of a release whose objects something else manages by
// now. Helm deletes and overwrites by name what the manifests of a release
// list: a record left from before Argo CD, or another release, took over
// would take the running application with it. One such object is enough, and
// so is one that cannot be read: only an object that is not there is free.
type guard struct {
	cfg             *action.Configuration
	namespace, name string
	// verb says what was not done.
	verb string
	// adds: the objects are ones the release does not have yet, and its
	// record is in order.
	adds          bool
	taken, owners map[string]bool
	// free are the objects that carry no mark.
	free kube.ResourceList
	// unseen: Argo CD is here, and the user may not list its applications.
	unseen bool
	// refused is what Run answered: Helm wraps it in words of its own.
	refused error
}

func newGuard(cfg *action.Configuration, namespace, name, verb string) *guard {
	return &guard{cfg: cfg, namespace: namespace, name: name, verb: verb, taken: map[string]bool{}, owners: map[string]bool{}}
}

// recorded looks at what the release's own manifests list.
func (g *guard) recorded(manifests ...string) error {
	seen := map[string]bool{}
	for _, m := range manifests {
		if seen[m] {
			continue
		}
		seen[m] = true
		if g.verb == uninstalled {
			var err error
			if m, err = deletedOf(m); err != nil {
				return fmt.Errorf("reading what %s installed: %w", g.name, err)
			}
		}
		list, err := g.cfg.KubeClient.Build(strings.NewReader(m), false)
		if err != nil {
			return fmt.Errorf("reading what %s installed: %w", g.name, err)
		}
		if err := g.look(list); err != nil {
			return err
		}
	}
	return g.verdict()
}

// Run looks at what a chart is about to write. It is Helm's hook after the
// rendering, before a template's object is written, and changes nothing.
// Only what is in crds/ is there already by then: Helm makes those it does
// not find, and never writes over one.
func (g *guard) Run(rendered *bytes.Buffer) (*bytes.Buffer, error) {
	list, err := g.cfg.KubeClient.Build(bytes.NewReader(rendered.Bytes()), false)
	if err != nil {
		// Helm builds the same text next, before it writes, and says what is wrong with it.
		return rendered, nil
	}
	g.adds = true
	if g.refused = g.look(list); g.refused == nil {
		g.refused = g.verdict()
	}
	return rendered, g.refused
}

func (g *guard) look(list kube.ResourceList) error {
	for _, i := range list {
		if err := i.Get(); apierrors.IsNotFound(err) {
			continue
		} else if err != nil {
			return fmt.Errorf("reading %s, to see who manages it: %w", i.ObjectName(), err)
		}
		o, err := meta.Accessor(i.Object)
		if err != nil {
			return fmt.Errorf("reading %s, to see who manages it: %w", i.ObjectName(), err)
		}
		if by := ownerOf(o, g.namespace, g.name); by != "" {
			g.owners[by], g.taken[i.ObjectName()] = true, true
		} else {
			g.free = append(g.free, i)
		}
	}
	return nil
}

// thing is an object as an Application's status names it.
type thing struct{ group, kind, namespace, name string }

// unseen is said of a release that was removed on the marks alone.
const unseen = "Argo CD is in this cluster and you may not list its applications: whether one of them deploys these objects was not checked."

// here are the names an Application gives the cluster its Argo CD runs in.
// Another address may be this cluster too: only the marks tell then.
var here = []string{"", "in-cluster", "https://kubernetes.default.svc"}

// ask looks for the objects without a mark among what the Applications say
// they deploy. An Argo CD that tracks by a label the chart sets itself finds
// nothing to change, and leaves no mark. The user's own rights count: who may
// not list Applications is not told of them: the marks decide alone, and the
// answer says so.
func (g *guard) ask() error {
	c, err := g.cfg.RESTClientGetter.ToRESTConfig()
	if err != nil {
		return err
	}
	client, err := dynamic.NewForConfig(c)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	deploys := map[thing]string{}
	for next := ""; ; {
		l, err := client.Resource(applications).List(ctx, metav1.ListOptions{Limit: 100, Continue: next})
		if apierrors.IsNotFound(err) {
			return nil
		}
		if apierrors.IsForbidden(err) {
			// Without the right the answer is the same where there is no Argo CD.
			d, err := discovery.NewDiscoveryClientForConfig(c)
			if err != nil {
				return err
			}
			_, err = d.ServerResourcesForGroupVersion(applications.GroupVersion().String())
			g.unseen = !apierrors.IsNotFound(err)
			return nil
		}
		if err != nil {
			return fmt.Errorf("reading the Argo CD applications, to see what they deploy: %w", err)
		}
		for _, a := range l.Items {
			server, _, _ := unstructured.NestedString(a.Object, "spec", "destination", "server")
			name, _, _ := unstructured.NestedString(a.Object, "spec", "destination", "name")
			if !slices.Contains(here, server) || !slices.Contains(here, name) {
				continue
			}
			all, _, _ := unstructured.NestedSlice(a.Object, "status", "resources")
			for _, r := range all {
				if m, ok := r.(map[string]any); ok {
					s := func(k string) string { v, _ := m[k].(string); return v }
					deploys[thing{s("group"), s("kind"), s("namespace"), s("name")}] = a.GetName()
				}
			}
		}
		if next = l.GetContinue(); next == "" {
			break
		}
	}
	for _, i := range g.free {
		k := i.Mapping.GroupVersionKind
		if app := deploys[thing{k.Group, k.Kind, i.Namespace, i.Name}]; app != "" {
			g.owners["the Argo CD application "+app], g.taken[i.ObjectName()] = true, true
		}
	}
	return nil
}

func (g *guard) verdict() error {
	otherwise := fmt.Sprintf("If nothing manages them any more, take the marks off them, such as the annotation %s: Galleria's README says how, under Limits.", argoTracking)
	if len(g.taken) == 0 && len(g.free) > 0 {
		if err := g.ask(); err != nil {
			return err
		}
		otherwise = "They carry no mark of it: the application itself lists them. If it is not to manage them, delete it without its objects."
	}
	if len(g.taken) == 0 {
		return nil
	}
	const show = 5
	what, more := sorted(g.taken), ""
	if n := len(what) - show; n > 0 {
		what, more = what[:show], fmt.Sprintf(" and %d more", n)
	}
	did, instead := "installed", "Remove the Helm release with its objects kept: only its record goes."
	if g.adds {
		did = "would write"
		switch g.verb {
		case installed:
			instead = "Choose another name or namespace, or change it where it is managed."
		case rolledBack:
			instead = "The release itself is in order: go back to a revision without it."
		default:
			instead = "The release itself is in order: give the object another name in the chart's values, or leave it out."
		}
	}
	// Not NewConflict: its words tell of an object that changed meanwhile.
	return &apierrors.StatusError{ErrStatus: metav1.Status{
		Status: metav1.StatusFailure, Code: http.StatusConflict, Reason: metav1.StatusReasonConflict,
		Details: &metav1.StatusDetails{Group: Resource.Group, Kind: Resource.Resource, Name: g.name},
		Message: fmt.Sprintf("Managed elsewhere: %s was not %s, because %s manages what it %s (%s%s). %s %s",
			g.name, g.verb, strings.Join(sorted(g.owners), " and "), did, strings.Join(what, ", "), more, instead, otherwise),
	}}
}

// deletedOf is the part of a manifest an uninstall deletes: Helm leaves a
// document with its policy "keep" where it is. It reads the document's own
// annotations only: what a List holds is deleted, whatever its items say.
func deletedOf(manifest string) (string, error) {
	_, docs, err := releaseutil.SortManifests(releaseutil.SplitManifests(manifest), nil, releaseutil.UninstallOrder)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	for _, d := range docs {
		if d.Head.Metadata != nil && strings.ToLower(strings.TrimSpace(d.Head.Metadata.Annotations[kube.ResourcePolicyAnno])) == kube.KeepPolicy {
			continue
		}
		b.WriteString("\n---\n" + d.Content)
	}
	return b.String(), nil
}

func sorted(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// current are the manifests a change of a release starts from: its last
// revision and, when that one failed, the one deployed before it.
func current(cfg *action.Configuration, name string) ([]string, error) {
	last, err := cfg.Releases.Last(name)
	if err != nil {
		return nil, asStatus(err, name)
	}
	out := []string{last.Manifest}
	switch dep, err := cfg.Releases.Deployed(name); {
	case err == nil:
		out = append(out, dep.Manifest)
	case !errors.Is(err, driver.ErrReleaseNotFound) && !errors.Is(err, driver.ErrNoDeployedReleases):
		return nil, asStatus(err, name)
	}
	return out, nil
}

// What was not done, in the words of a refusal.
const (
	installed   = "installed"
	uninstalled = "uninstalled"
	upgraded    = "changed"
	rolledBack  = "rolled back"
)

const (
	argoTracking  = "argocd.argoproj.io/tracking-id"
	argoInstance  = "argocd.argoproj.io/instance"
	helmRelease   = "meta.helm.sh/release-name"
	helmNamespace = "meta.helm.sh/release-namespace"
)

// argoManagers are the names Argo CD's controller writes objects under
// (managedFields): the one it applies with, and its program's, which older
// versions left there.
var argoManagers = []string{"argocd-controller", "argocd-application-controller"}

// ownerOf names who manages a live object, when it is not the release. The
// label app.kubernetes.io/instance, which Argo CD tracked by before 3.0,
// proves nothing: charts set it to the release's name themselves. What such
// an Argo CD wrote is known by the name it writes under.
func ownerOf(o metav1.Object, namespace, name string) string {
	a := o.GetAnnotations()
	app, _, _ := strings.Cut(a[argoTracking], ":")
	if app == "" {
		app = o.GetLabels()[argoInstance]
	}
	if app != "" {
		return "the Argo CD application " + app
	}
	if slices.ContainsFunc(o.GetManagedFields(), func(f metav1.ManagedFieldsEntry) bool { return slices.Contains(argoManagers, f.Manager) }) {
		return "Argo CD"
	}
	if n, ns := a[helmRelease], a[helmNamespace]; n != "" && (n != name || (ns != "" && ns != namespace)) {
		if ns == "" {
			return "the Helm release " + n
		}
		return "the Helm release " + ns + "/" + n
	}
	return ""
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
