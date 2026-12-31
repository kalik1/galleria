// Package charts reads Helm charts from HTTP repositories and OCI
// registries: indexes for the store's search, and one chart's values,
// schema, documentation and rendered manifest.
package charts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Masterminds/semver/v3"
	"golang.org/x/sync/singleflight"
	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chart/loader"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/registry"
	"helm.sh/helm/v3/pkg/repo"
	"net/http"
	"sigs.k8s.io/yaml"

	"github.com/kalik1/galleria/hub/internal/fetch"
	"github.com/kalik1/galleria/hub/internal/sources"
)

// Limits of what the hub downloads.
const (
	maxIndex = 64 << 20
	maxChart = 16 << 20
	indexTTL = 10 * time.Minute
)

// Ref names a chart. Source, when set, gives the credentials and TLS
// settings; they are used only for that Source's own repository.
type Ref struct {
	Source  string `json:"source,omitempty"`
	RepoURL string `json:"repoURL"`
	Chart   string `json:"chart"`
	Version string `json:"version,omitempty"`
}

// Entry is a chart in an index, as the store lists it.
type Entry struct {
	Source      string   `json:"source"`
	RepoURL     string   `json:"repoURL"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	AppVersion  string   `json:"appVersion,omitempty"`
	Description string   `json:"description,omitempty"`
	Icon        string   `json:"icon,omitempty"`
	Home        string   `json:"home,omitempty"`
	Keywords    []string `json:"keywords,omitempty"`
	Deprecated  bool     `json:"deprecated,omitempty"`
	Created     string   `json:"created,omitempty"`
}

// Version is one version of a chart.
type Version struct {
	Version    string `json:"version"`
	AppVersion string `json:"appVersion,omitempty"`
	Created    string `json:"created,omitempty"`
}

// Client reads charts.
type Client struct {
	Reader *sources.Reader

	mu      sync.Mutex
	indexes map[string]*cachedIndex
	loading singleflight.Group
}

// heavy bounds what can take tens of megabytes or seconds of CPU at once:
// index downloads, chart pulls and renders. More wait their turn.
var heavy = make(chan struct{}, 3)

func acquire(ctx context.Context) (func(), error) {
	select {
	case heavy <- struct{}{}:
		return func() { <-heavy }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// minRefresh is how often an index is read again on request: a refresh
// right after another reuses its answer.
const minRefresh = time.Minute

type cachedIndex struct {
	at    time.Time
	index *repo.IndexFile
}

type access struct {
	opts fetch.Options
	auth fetch.Auth
}

// IsOCI reports whether a repository is an OCI registry.
func IsOCI(u string) bool { return strings.HasPrefix(u, "oci://") }

// SameRepo reports whether two repository addresses are the same.
func SameRepo(a, b string) bool {
	return strings.TrimRight(a, "/") == strings.TrimRight(b, "/")
}

func (c *Client) access(ctx context.Context, name, repoURL string) (access, error) {
	if name == "" {
		return access{}, nil
	}
	s, err := c.Reader.Source(ctx, name)
	if err != nil {
		return access{}, err
	}
	// The credentials go to the Source's own repository only, whatever the
	// caller asked for.
	if !SameRepo(s.Spec.URL, repoURL) {
		return access{}, fmt.Errorf("source %s is %s, not %s", name, s.Spec.URL, repoURL)
	}
	a := access{opts: fetch.Options{CABundle: []byte(s.Spec.CABundle), Insecure: s.Spec.InsecureSkipTLSVerify}}
	data, err := c.Reader.Secret(ctx, s.Spec.SecretRef)
	if err != nil {
		return access{}, err
	}
	a.auth = fetch.Auth{Username: string(data["username"]), Password: string(data["password"])}
	return a, nil
}

// Index reads a repository's index, from a ten-minute cache unless refresh.
func (c *Client) Index(ctx context.Context, source, repoURL string, refresh bool) (*repo.IndexFile, error) {
	key := source + "|" + strings.TrimRight(repoURL, "/")
	c.mu.Lock()
	if c.indexes == nil {
		c.indexes = map[string]*cachedIndex{}
	}
	hit := c.indexes[key]
	c.mu.Unlock()
	a, err := c.access(ctx, source, repoURL)
	if err != nil {
		return nil, err
	}
	if hit != nil && time.Since(hit.at) < indexTTL && (!refresh || time.Since(hit.at) < minRefresh) {
		return hit.index, nil
	}
	// One download per index, however many ask for it at once.
	v, err, _ := c.loading.Do(key, func() (any, error) { return c.download(ctx, key, repoURL, a) })
	if err != nil {
		return nil, err
	}
	return v.(*repo.IndexFile), nil
}

func (c *Client) download(ctx context.Context, key, repoURL string, a access) (*repo.IndexFile, error) {
	release, err := acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	hc, err := fetch.Client(a.opts)
	if err != nil {
		return nil, err
	}
	b, _, err := fetch.Get(ctx, hc, strings.TrimRight(repoURL, "/")+"/index.yaml", a.auth, maxIndex)
	if err != nil {
		return nil, fmt.Errorf("reading the repository's index: %w", err)
	}
	idx := &repo.IndexFile{}
	if err := yaml.Unmarshal(b, idx); err != nil {
		return nil, fmt.Errorf("the repository's index is not valid YAML: %w", err)
	}
	for name, vs := range idx.Entries {
		kept := vs[:0]
		for _, v := range vs {
			if v != nil && v.Metadata != nil && v.Version != "" {
				v.Maintainers, v.Dependencies, v.Annotations, v.Sources = nil, nil, nil, nil
				kept = append(kept, v)
			}
		}
		idx.Entries[name] = kept
	}
	idx.SortEntries()
	c.mu.Lock()
	// A few indexes at most: each can take tens of megabytes.
	if len(c.indexes) >= 24 {
		oldest, at := "", time.Now()
		for k, v := range c.indexes {
			if v.at.Before(at) {
				oldest, at = k, v.at
			}
		}
		delete(c.indexes, oldest)
	}
	c.indexes[key] = &cachedIndex{at: time.Now(), index: idx}
	c.mu.Unlock()
	return idx, nil
}

// List returns the newest version of each chart of a Source.
func (c *Client) List(ctx context.Context, s sources.Source, refresh bool) ([]Entry, error) {
	if s.Spec.Type == sources.TypeOCI {
		out := make([]Entry, 0, len(s.Spec.Charts))
		for _, name := range s.Spec.Charts {
			out = append(out, Entry{Source: s.Name, RepoURL: s.Spec.URL, Name: name})
		}
		return out, nil
	}
	idx, err := c.Index(ctx, s.Name, s.Spec.URL, refresh)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(idx.Entries))
	for name, vs := range idx.Entries {
		v := newest(vs)
		if v == nil || v.Type == "library" {
			continue
		}
		out = append(out, Entry{Source: s.Name, RepoURL: s.Spec.URL, Name: name, Version: v.Version, AppVersion: v.AppVersion,
			Description: v.Description, Icon: v.Icon, Home: v.Home, Keywords: v.Keywords, Deprecated: v.Deprecated, Created: stamp(v.Created)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// newest is the newest stable version, else the newest of all.
func newest(vs repo.ChartVersions) *repo.ChartVersion {
	for _, v := range vs {
		if !strings.Contains(strings.SplitN(v.Version, "+", 2)[0], "-") {
			return v
		}
	}
	if len(vs) > 0 {
		return vs[0]
	}
	return nil
}

func stamp(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// ociRef is the repository of a chart in a registry. Artifact Hub gives the
// chart's whole path, others the registry path above it.
func ociRef(r Ref) string {
	p := strings.TrimRight(strings.TrimPrefix(r.RepoURL, "oci://"), "/")
	if r.Chart == "" || p == r.Chart || strings.HasSuffix(p, "/"+r.Chart) {
		return p
	}
	return p + "/" + r.Chart
}

func (c *Client) registryClient(r Ref, a access) (*registry.Client, error) {
	t, err := fetch.Transport(a.opts)
	if err != nil {
		return nil, err
	}
	opts := []registry.ClientOption{
		registry.ClientOptWriter(io.Discard),
		registry.ClientOptHTTPClient(&http.Client{Transport: t, Timeout: 45 * time.Second}),
		registry.ClientOptCredentialsFile("/nonexistent"),
	}
	if a.auth.Username != "" || a.auth.Password != "" {
		opts = append(opts, registry.ClientOptBasicAuth(a.auth.Username, a.auth.Password))
	}
	return registry.NewClient(opts...)
}

// maxDated is how many versions above the one in use get their date: each is
// two small requests to the registry.
const maxDated = 5

// date says when the version in use and the highest ones above it were
// published. A registry lists tags without dates, and the highest number can
// be an old one, from a numbering given up since. What cannot be read stays
// without a date.
func date(rc *registry.Client, repository, inUse string, vs []Version) {
	at, err := semver.NewVersion(inUse)
	if err != nil {
		return
	}
	var above, same []*Version
	for i := range vs {
		v, err := semver.NewVersion(vs[i].Version)
		switch {
		case err != nil:
		case v.Equal(at):
			same = append(same, &vs[i])
		case v.GreaterThan(at) && len(above) < maxDated && (v.Prerelease() == "" || at.Prerelease() != ""):
			above = append(above, &vs[i])
		}
	}
	if len(above) == 0 {
		return
	}
	var wg sync.WaitGroup
	for _, v := range append(above, same...) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v.Created = published(rc, repository, v.Version)
		}()
	}
	wg.Wait()
}

// published reads a chart's date from its manifest, without the chart.
func published(rc *registry.Client, repository, version string) string {
	res, err := rc.Pull(repository+":"+strings.ReplaceAll(version, "+", "_"),
		registry.PullOptWithChart(false), registry.PullOptWithProv(true), registry.PullOptIgnoreMissingProv(true))
	if err != nil {
		return ""
	}
	var m struct {
		Annotations map[string]string `json:"annotations"`
	}
	if err := json.Unmarshal(res.Manifest.Data, &m); err != nil {
		return ""
	}
	t, err := time.Parse(time.RFC3339, m.Annotations["org.opencontainers.image.created"])
	if err != nil {
		return ""
	}
	return stamp(t)
}

// Versions lists a chart's versions, newest first. For a registry, r.Version
// is the one in use: it and those above it get their dates.
func (c *Client) Versions(ctx context.Context, r Ref) ([]Version, error) {
	if IsOCI(r.RepoURL) {
		a, err := c.access(ctx, r.Source, r.RepoURL)
		if err != nil {
			return nil, err
		}
		rc, err := c.registryClient(r, a)
		if err != nil {
			return nil, err
		}
		tags, err := rc.Tags(ociRef(r))
		if err != nil {
			return nil, fmt.Errorf("reading the chart's tags: %w", err)
		}
		out := make([]Version, 0, len(tags))
		for _, t := range tags {
			out = append(out, Version{Version: t})
		}
		date(rc, ociRef(r), r.Version, out)
		return out, nil
	}
	idx, err := c.Index(ctx, r.Source, r.RepoURL, false)
	if err != nil {
		return nil, err
	}
	vs := idx.Entries[r.Chart]
	if len(vs) == 0 {
		return nil, fmt.Errorf("the repository has no chart %q", r.Chart)
	}
	out := make([]Version, 0, len(vs))
	for _, v := range vs {
		out = append(out, Version{Version: v.Version, AppVersion: v.AppVersion, Created: stamp(v.Created)})
	}
	return out, nil
}

// Load downloads a chart. Without a version it is the newest stable one.
func (c *Client) Load(ctx context.Context, r Ref) (*chart.Chart, error) {
	if r.RepoURL == "" || (r.Chart == "" && !IsOCI(r.RepoURL)) {
		return nil, errors.New("a chart needs its repository and name")
	}
	a, err := c.access(ctx, r.Source, r.RepoURL)
	if err != nil {
		return nil, err
	}
	var b []byte
	if IsOCI(r.RepoURL) {
		if r.Version == "" {
			vs, err := c.Versions(ctx, r)
			if err != nil {
				return nil, err
			}
			if r.Version = newestTag(vs); r.Version == "" {
				return nil, errors.New("the registry lists no version of this chart")
			}
		}
		rc, err := c.registryClient(r, a)
		if err != nil {
			return nil, err
		}
		release, err := acquire(ctx)
		if err != nil {
			return nil, err
		}
		defer release()
		res, err := rc.Pull(ociRef(r)+":"+strings.ReplaceAll(r.Version, "+", "_"), registry.PullOptWithChart(true))
		if err != nil {
			return nil, fmt.Errorf("pulling the chart: %w", err)
		}
		if len(res.Chart.Data) > maxChart {
			return nil, fmt.Errorf("the chart is larger than %d MiB", maxChart>>20)
		}
		b = res.Chart.Data
	} else {
		idx, err := c.Index(ctx, r.Source, r.RepoURL, false)
		if err != nil {
			return nil, err
		}
		cv := pick(idx.Entries[r.Chart], r.Version)
		if cv == nil {
			return nil, fmt.Errorf("the repository has no version %q of the chart %q", r.Version, r.Chart)
		}
		if len(cv.URLs) == 0 {
			return nil, fmt.Errorf("the repository gives no address for %s %s", r.Chart, cv.Version)
		}
		if strings.HasPrefix(cv.URLs[0], "oci://") {
			p := strings.TrimPrefix(cv.URLs[0], "oci://")
			if i := strings.LastIndex(p, ":"); i > strings.LastIndex(p, "/") {
				p = p[:i]
			}
			return c.Load(ctx, Ref{RepoURL: "oci://" + p, Chart: r.Chart, Version: cv.Version})
		}
		abs, err := repo.ResolveReferenceURL(strings.TrimRight(r.RepoURL, "/")+"/", cv.URLs[0])
		if err != nil {
			return nil, err
		}
		hc, err := fetch.Client(a.opts)
		if err != nil {
			return nil, err
		}
		auth := a.auth
		if !sameHost(abs, r.RepoURL) {
			auth = fetch.Auth{}
		}
		if b, _, err = fetch.Get(ctx, hc, abs, auth, maxChart); err != nil {
			return nil, fmt.Errorf("downloading the chart: %w", err)
		}
	}
	ch, err := loader.LoadArchive(bytes.NewReader(b))
	if err != nil {
		return nil, fmt.Errorf("the download is not a Helm chart: %w", err)
	}
	return ch, nil
}

func pick(vs repo.ChartVersions, version string) *repo.ChartVersion {
	if version == "" {
		return newest(vs)
	}
	for _, v := range vs {
		if v.Version == version || strings.TrimPrefix(v.Version, "v") == strings.TrimPrefix(version, "v") {
			return v
		}
	}
	return nil
}

func newestTag(vs []Version) string {
	for _, v := range vs {
		if !strings.Contains(v.Version, "-") {
			return v.Version
		}
	}
	if len(vs) > 0 {
		return vs[0].Version
	}
	return ""
}

func sameHost(a, b string) bool {
	x, e1 := url.Parse(a)
	y, e2 := url.Parse(b)
	return e1 == nil && e2 == nil && x.Host == y.Host && x.Scheme == y.Scheme
}

// Details is what the store shows of a chart.
type Details struct {
	Name         string              `json:"name"`
	Version      string              `json:"version"`
	AppVersion   string              `json:"appVersion,omitempty"`
	Description  string              `json:"description,omitempty"`
	KubeVersion  string              `json:"kubeVersion,omitempty"`
	Home         string              `json:"home,omitempty"`
	Icon         string              `json:"icon,omitempty"`
	Sources      []string            `json:"sources,omitempty"`
	Keywords     []string            `json:"keywords,omitempty"`
	Maintainers  []*chart.Maintainer `json:"maintainers,omitempty"`
	Dependencies []*chart.Dependency `json:"dependencies,omitempty"`
	Deprecated   bool                `json:"deprecated,omitempty"`
	Annotations  map[string]string   `json:"annotations,omitempty"`
	Values       string              `json:"values"`
	Schema       string              `json:"schema,omitempty"`
	Readme       string              `json:"readme,omitempty"`
	CRDs         []string            `json:"crds,omitempty"`
	Templates    []File              `json:"templates,omitempty"`
}

// File is one of the chart's files.
type File struct {
	Name string `json:"name"`
	Data string `json:"data"`
}

// Inspect describes a chart.
func Inspect(ch *chart.Chart, templates bool) Details {
	m := ch.Metadata
	d := Details{Name: m.Name, Version: m.Version, AppVersion: m.AppVersion, Description: m.Description, KubeVersion: m.KubeVersion,
		Home: m.Home, Icon: m.Icon, Sources: m.Sources, Keywords: m.Keywords, Maintainers: m.Maintainers, Dependencies: m.Dependencies,
		Deprecated: m.Deprecated, Annotations: m.Annotations, Schema: string(ch.Schema)}
	for _, f := range ch.Raw {
		if f.Name == chartutil.ValuesfileName {
			// The file itself: its comments are the documentation.
			d.Values = string(f.Data)
		}
	}
	for _, f := range ch.Files {
		if d.Readme == "" && strings.EqualFold(f.Name, "README.md") {
			d.Readme = string(f.Data)
		}
	}
	for _, crd := range ch.CRDObjects() {
		for _, name := range crdNames(string(crd.File.Data)) {
			d.CRDs = append(d.CRDs, name)
		}
	}
	if templates {
		for _, f := range ch.Templates {
			d.Templates = append(d.Templates, File{Name: f.Name, Data: string(f.Data)})
		}
	}
	return d
}

var crdName = regexp.MustCompile(`(?m)^  name:\s*["']?([a-z0-9.-]+\.[a-z0-9.-]+)["']?\s*$`)

func crdNames(doc string) []string {
	var out []string
	for _, m := range crdName.FindAllStringSubmatch(doc, -1) {
		out = append(out, m[1])
	}
	return out
}

// RenderOptions are the inputs of Render.
type RenderOptions struct {
	Release     string
	Namespace   string
	Values      map[string]any
	KubeVersion *chartutil.KubeVersion
	APIVersions []string
}

// Rendered is a chart rendered without touching the cluster.
type Rendered struct {
	Version  string `json:"version"`
	Manifest string `json:"manifest"`
	Notes    string `json:"notes,omitempty"`
	Hooks    []Hook `json:"hooks,omitempty"`
}

// Hook is one of the chart's hooks.
type Hook struct {
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	Events   []string `json:"events"`
	Manifest string   `json:"manifest"`
}

// Render renders a chart as `helm template` does. It makes no API call, so
// the chart's lookup function finds nothing.
func Render(ctx context.Context, ch *chart.Chart, o RenderOptions) (*Rendered, error) {
	if o.Release == "" {
		o.Release = "release-name"
	}
	if o.Namespace == "" {
		o.Namespace = "default"
	}
	release, err := acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	in := action.NewInstall(&action.Configuration{Log: func(string, ...any) {}})
	in.DryRun, in.ClientOnly, in.Replace, in.IncludeCRDs = true, true, true, true
	in.ReleaseName, in.Namespace = o.Release, o.Namespace
	in.KubeVersion, in.APIVersions = o.KubeVersion, o.APIVersions
	rel, err := in.RunWithContext(ctx, ch, o.Values)
	if err != nil {
		return nil, err
	}
	r := &Rendered{Version: ch.Metadata.Version, Manifest: rel.Manifest}
	if rel.Info != nil {
		r.Notes = rel.Info.Notes
	}
	for _, h := range rel.Hooks {
		ev := make([]string, 0, len(h.Events))
		for _, e := range h.Events {
			ev = append(ev, e.String())
		}
		r.Hooks = append(r.Hooks, Hook{Name: h.Name, Kind: h.Kind, Events: ev, Manifest: h.Manifest})
	}
	return r, nil
}

// ParseValues reads a values file.
func ParseValues(s string) (map[string]any, error) {
	v, err := chartutil.ReadValues([]byte(s))
	if err != nil {
		return nil, fmt.Errorf("the values are not valid YAML: %w", err)
	}
	if v == nil {
		v = map[string]any{}
	}
	return v, nil
}
