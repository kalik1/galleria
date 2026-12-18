package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chartutil"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apiserver/pkg/authentication/user"
	"k8s.io/apiserver/pkg/endpoints/request"
	"k8s.io/client-go/discovery"
	"k8s.io/klog/v2"

	"github.com/kalik1/galleria/hub/internal/charts"
	"github.com/kalik1/galleria/hub/internal/fetch"
	"github.com/kalik1/galleria/hub/internal/gitops"
	"github.com/kalik1/galleria/hub/internal/releases"
	"github.com/kalik1/galleria/hub/internal/sources"
)

const maxBody = 8 << 20

// API serves the calls, once the server's filters have authenticated and
// authorized them (by resource and verb, as every Kubernetes API).
type API struct {
	Version   string
	Reader    *sources.Reader
	Charts    *charts.Client
	Releases  *releases.Engine
	Git       *gitops.Service
	Discovery discovery.DiscoveryInterface

	capsMu sync.Mutex
	capsAt time.Time
	kube   *chartutil.KubeVersion
	apis   []string
}

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	info, ok := request.RequestInfoFrom(r.Context())
	u, ok2 := request.UserFrom(r.Context())
	if !ok || !ok2 || !info.IsResourceRequest {
		writeError(w, notFound())
		return
	}
	// Catalogs, charts and repositories are cluster-scoped. The API server
	// still proxies .../namespaces/<ns>/<resource> and authorizes it in that
	// namespace: a RoleBinding there must not reach them.
	if info.Namespace != "" && info.Resource != "releases" {
		writeError(w, notFound())
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBody)
	var (
		out any
		err error
	)
	switch info.Resource {
	case "catalogs":
		out, err = a.catalogs(w, r, info)
	case "charts":
		out, err = a.charts(r, info)
	case "releases":
		out, err = a.releases(r, info, u)
	case "repositories":
		out, err = a.repositories(r, info, u)
	default:
		err = notFound()
	}
	if errors.Is(err, errWritten) {
		return
	}
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

var errWritten = errors.New("answered")

func notFound() error {
	return &apierrors.StatusError{ErrStatus: metav1.Status{Status: metav1.StatusFailure, Code: http.StatusNotFound,
		Reason: metav1.StatusReasonNotFound, Message: "the server could not find the requested resource"}}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		klog.V(2).InfoS("Writing an answer", "err", err)
	}
}

// writeError answers a Status. An error that is not one is what the chart,
// the repository or the forge said: 422, with its words.
func writeError(w http.ResponseWriter, err error) {
	var st apierrors.APIStatus
	s := metav1.Status{}
	switch {
	case errors.As(err, &st):
		s = st.Status()
		// Helm wraps the API server's answer with what it was doing.
		s.Message = err.Error()
	case errors.Is(err, gitops.ErrConflict):
		s = metav1.Status{Code: http.StatusConflict, Reason: metav1.StatusReasonConflict, Message: err.Error()}
	case errors.Is(err, context.DeadlineExceeded):
		s = metav1.Status{Code: http.StatusGatewayTimeout, Reason: metav1.StatusReasonTimeout, Message: "it took too long: " + err.Error()}
	default:
		s = metav1.Status{Code: http.StatusUnprocessableEntity, Reason: metav1.StatusReasonInvalid, Message: err.Error()}
	}
	if s.Code == 0 {
		s.Code = http.StatusInternalServerError
	}
	s.TypeMeta = metav1.TypeMeta{Kind: "Status", APIVersion: "v1"}
	s.Status = metav1.StatusFailure
	writeJSON(w, int(s.Code), s)
}

func decode(r *http.Request, into any) error {
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(into); err != nil {
		return apierrors.NewBadRequest("the body is not valid: " + err.Error())
	}
	return nil
}

/* ---------------------------------------------------------- catalogs */

type sourceState struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
	Error string `json:"error,omitempty"`
}

type catalogAnswer struct {
	Hub     string         `json:"hub"`
	Entries []charts.Entry `json:"entries"`
	Sources []sourceState  `json:"sources"`
}

func (a *API) catalogs(w http.ResponseWriter, r *http.Request, info *request.RequestInfo) (any, error) {
	switch {
	case info.Verb == "get" && info.Name == "entries" && info.Subresource == "":
		return a.entries(r)
	case info.Verb == "get" && info.Subresource == "artifacthub":
		return nil, a.artifactHub(w, r, info)
	case info.Verb == "list":
		return struct {
			metav1.TypeMeta
			Metadata metav1.ListMeta `json:"metadata"`
			Hub      string          `json:"hub"`
			Items    []struct{}      `json:"items"`
		}{metav1.TypeMeta{Kind: "CatalogList", APIVersion: gv.String()}, metav1.ListMeta{}, a.Version, []struct{}{}}, nil
	}
	return nil, notFound()
}

// entries lists the charts of every Helm and OCI Source. A Source that does
// not answer is an entry in sources, not a failure of the store.
func (a *API) entries(r *http.Request) (any, error) {
	list, err := a.Reader.Sources(r.Context())
	if err != nil {
		return nil, err
	}
	refresh := r.URL.Query().Get("refresh") == "true"
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	out := catalogAnswer{Hub: a.Version, Entries: []charts.Entry{}, Sources: []sourceState{}}
	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)
	for _, s := range list {
		if s.Spec.Type == sources.TypeArtifactHub {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			es, err := a.Charts.List(ctx, s, refresh)
			st := sourceState{Name: s.Name, Count: len(es)}
			if err != nil {
				st.Error = err.Error()
			}
			mu.Lock()
			defer mu.Unlock()
			out.Entries = append(out.Entries, es...)
			out.Sources = append(out.Sources, st)
		}()
	}
	wg.Wait()
	return out, nil
}

// artifactHub passes a read of an ArtifactHub Source on, for browsers that
// cannot reach it: GET catalogs/<source>/artifacthub?path=/api/v1/...
func (a *API) artifactHub(w http.ResponseWriter, r *http.Request, info *request.RequestInfo) error {
	s, err := a.Reader.Source(r.Context(), info.Name)
	if err != nil {
		return err
	}
	if s.Spec.Type != sources.TypeArtifactHub {
		return apierrors.NewBadRequest(info.Name + " is not an Artifact Hub source")
	}
	p, err := url.Parse(r.URL.Query().Get("path"))
	if err != nil || p.IsAbs() || p.Host != "" || strings.Contains(p.Path, "..") ||
		(!strings.HasPrefix(p.Path, "/api/v1/packages/") && !strings.HasPrefix(p.Path, "/image/")) {
		return apierrors.NewBadRequest("path must be a package or an image of Artifact Hub")
	}
	hc, err := fetch.Client(fetch.Options{CABundle: []byte(s.Spec.CABundle), Insecure: s.Spec.InsecureSkipTLSVerify})
	if err != nil {
		return err
	}
	b, h, err := fetch.Get(r.Context(), hc, strings.TrimRight(s.Spec.URL, "/")+p.String(), fetch.Auth{}, 8<<20)
	if err != nil {
		return err
	}
	ct := h.Get("Content-Type")
	if !strings.HasPrefix(ct, "application/json") && !strings.HasPrefix(ct, "image/") {
		return fmt.Errorf("%s answered %q", s.Spec.URL, ct)
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	if v := h.Get("Pagination-Total-Count"); v != "" {
		w.Header().Set("Pagination-Total-Count", v)
	}
	_, _ = w.Write(b)
	return errWritten
}

/* ------------------------------------------------------------ charts */

type chartCall struct {
	charts.Ref
	Templates bool   `json:"templates,omitempty"`
	Release   string `json:"release,omitempty"`
	Namespace string `json:"namespace,omitempty"`
	Values    string `json:"values,omitempty"`
}

func (a *API) charts(r *http.Request, info *request.RequestInfo) (any, error) {
	if info.Verb != "create" {
		return nil, notFound()
	}
	var c chartCall
	if err := decode(r, &c); err != nil {
		return nil, err
	}
	switch info.Name {
	case "versions":
		vs, err := a.Charts.Versions(r.Context(), c.Ref)
		return map[string]any{"versions": vs}, err
	case "inspect":
		ch, err := a.Charts.Load(r.Context(), c.Ref)
		if err != nil {
			return nil, err
		}
		return charts.Inspect(ch, c.Templates), nil
	case "render":
		values, err := charts.ParseValues(c.Values)
		if err != nil {
			return nil, err
		}
		ch, err := a.Charts.Load(r.Context(), c.Ref)
		if err != nil {
			return nil, err
		}
		kube, apis := a.capabilities()
		return charts.Render(r.Context(), ch, charts.RenderOptions{Release: c.Release, Namespace: c.Namespace, Values: values, KubeVersion: kube, APIVersions: apis})
	}
	return nil, notFound()
}

// capabilities are the cluster's version and APIs, as charts test them.
func (a *API) capabilities() (*chartutil.KubeVersion, []string) {
	a.capsMu.Lock()
	defer a.capsMu.Unlock()
	if a.Discovery == nil || (a.kube != nil && time.Since(a.capsAt) < 5*time.Minute) {
		return a.kube, a.apis
	}
	if v, err := a.Discovery.ServerVersion(); err == nil {
		a.kube = &chartutil.KubeVersion{Version: v.GitVersion, Major: v.Major, Minor: v.Minor}
	}
	// A broken aggregated API fails its own group only.
	_, lists, _ := a.Discovery.ServerGroupsAndResources()
	apis := []string{}
	for _, l := range lists {
		apis = append(apis, l.GroupVersion)
		for _, res := range l.APIResources {
			if !strings.Contains(res.Name, "/") {
				apis = append(apis, l.GroupVersion+"/"+res.Kind)
			}
		}
	}
	a.apis, a.capsAt = apis, time.Now()
	return a.kube, a.apis
}

/* ---------------------------------------------------------- releases */

type releaseCall struct {
	Name string `json:"name"`
	// Chart is nil to keep the release's chart and change its values only.
	Chart           *charts.Ref `json:"chart,omitempty"`
	Values          string      `json:"values"`
	CreateNamespace bool        `json:"createNamespace,omitempty"`
	SkipCRDs        bool        `json:"skipCRDs,omitempty"`
	DryRun          bool        `json:"dryRun,omitempty"`
	Description     string      `json:"description,omitempty"`
	Rollback        int         `json:"rollback,omitempty"`
}

// objectHead makes an answer a Kubernetes object: clients that list every
// kind (controllers, kubectl) refuse one without kind and metadata.
type objectHead struct {
	metav1.TypeMeta
	Metadata struct {
		Name      string `json:"name"`
		Namespace string `json:"namespace"`
	} `json:"metadata"`
}

func headOf(name, namespace string) objectHead {
	h := objectHead{TypeMeta: metav1.TypeMeta{Kind: "Release", APIVersion: gv.String()}}
	h.Metadata.Name, h.Metadata.Namespace = name, namespace
	return h
}

type releaseItem struct {
	objectHead
	releases.Summary
}

type releaseItems struct {
	metav1.TypeMeta
	Metadata metav1.ListMeta `json:"metadata"`
	Items    []releaseItem   `json:"items"`
	// Partial: only the namespaces the caller may read are here.
	Partial bool `json:"partial,omitempty"`
}

func releaseList(l []releases.Summary) releaseItems {
	out := releaseItems{TypeMeta: metav1.TypeMeta{Kind: "ReleaseList", APIVersion: gv.String()}, Items: make([]releaseItem, 0, len(l))}
	for _, s := range l {
		out.Items = append(out.Items, releaseItem{headOf(s.Name, s.Namespace), s})
	}
	return out
}

func (a *API) releases(r *http.Request, info *request.RequestInfo, u user.Info) (any, error) {
	ns, name := info.Namespace, info.Name
	q := r.URL.Query()
	switch info.Verb {
	case "list":
		if ns == "" {
			l, partial, err := a.Releases.ListAllowed(r.Context(), u)
			if err != nil {
				return nil, err
			}
			out := releaseList(l)
			out.Partial = partial
			return out, nil
		}
		l, err := a.Releases.List(u, ns)
		if err != nil {
			return nil, err
		}
		return releaseList(l), nil
	case "get":
		if ns == "" || name == "" {
			return nil, notFound()
		}
		if info.Subresource == "history" {
			h, err := a.Releases.History(u, ns, name)
			return map[string]any{"items": h}, err
		}
		rev, _ := strconv.Atoi(q.Get("revision"))
		d, err := a.Releases.Get(u, ns, name, rev)
		if err != nil {
			return nil, err
		}
		return struct {
			objectHead
			*releases.Detail
		}{headOf(d.Name, d.Namespace), d}, nil
	case "create", "update":
		if ns == "" {
			return nil, apierrors.NewBadRequest("a release needs a namespace")
		}
		var c releaseCall
		if err := decode(r, &c); err != nil {
			return nil, err
		}
		if info.Verb == "update" {
			c.Name = name
		} else if name != "" && name != c.Name {
			// RBAC checked the name in the path.
			return nil, apierrors.NewBadRequest("the name in the path and in the body differ")
		}
		if q.Has("dryRun") {
			// kubectl --dry-run=server: nothing is changed.
			c.DryRun = true
			if c.Rollback > 0 {
				return nil, apierrors.NewBadRequest("a rollback cannot be tried as a dry run")
			}
		}
		if c.Name == "" {
			return nil, apierrors.NewBadRequest("a release needs a name")
		}
		if c.Rollback > 0 {
			if info.Verb != "update" {
				return nil, notFound()
			}
			klog.InfoS("Rolling back a release", "user", u.GetName(), "release", ns+"/"+name, "revision", c.Rollback)
			return map[string]string{"status": "ok"}, a.Releases.Rollback(u, ns, name, c.Rollback)
		}
		values, err := charts.ParseValues(c.Values)
		if err != nil {
			return nil, err
		}
		var ch *chart.Chart
		change := releases.Change{Name: c.Name, Namespace: ns, Values: values, CreateNamespace: c.CreateNamespace, SkipCRDs: c.SkipCRDs, DryRun: c.DryRun, Description: c.Description}
		if c.Chart != nil {
			change.Repo, change.Source = c.Chart.RepoURL, c.Chart.Source
			ch, err = a.Charts.Load(r.Context(), *c.Chart)
		} else if info.Verb == "update" {
			ch, err = a.Releases.CurrentChart(u, ns, name)
		} else {
			err = apierrors.NewBadRequest("an install needs a chart")
		}
		if err != nil {
			return nil, err
		}
		klog.InfoS("Changing a release", "user", u.GetName(), "release", ns+"/"+c.Name, "chart", ch.Metadata.Name, "version", ch.Metadata.Version, "verb", info.Verb, "dryRun", c.DryRun)
		if info.Verb == "create" {
			return a.Releases.Install(r.Context(), u, ch, change)
		}
		return a.Releases.Upgrade(r.Context(), u, ch, change)
	case "delete":
		if ns == "" || name == "" {
			return nil, notFound()
		}
		if q.Has("dryRun") {
			return nil, apierrors.NewBadRequest("an uninstall cannot be tried as a dry run")
		}
		keep := q.Get("keepResources") == "true"
		klog.InfoS("Removing a release", "user", u.GetName(), "release", ns+"/"+name, "keepResources", keep)
		msg, err := a.Releases.Uninstall(u, ns, name, keep)
		return map[string]string{"message": msg}, err
	}
	return nil, apierrors.NewMethodNotSupported(schema.GroupResource{Group: Group, Resource: "releases"}, info.Verb)
}

/* ------------------------------------------------------ repositories */

func (a *API) repositories(r *http.Request, info *request.RequestInfo, u user.Info) (any, error) {
	ctx, cancel := context.WithTimeout(r.Context(), 55*time.Second)
	defer cancel()
	switch {
	case info.Verb == "get" && info.Name != "" && info.Subresource == "":
		return a.Git.Read(ctx, info.Name)
	case info.Verb == "create" && info.Name != "" && info.Subresource == "":
		var c gitops.CommitRequest
		if err := decode(r, &c); err != nil {
			return nil, err
		}
		klog.InfoS("Committing", "user", u.GetName(), "target", info.Name, "files", len(c.Changes), "message", c.Message)
		return a.Git.Commit(ctx, info.Name, u.GetName(), c)
	}
	return nil, notFound()
}
