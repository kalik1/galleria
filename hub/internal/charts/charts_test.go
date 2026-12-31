package charts

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/registry"
	"helm.sh/helm/v3/pkg/repo"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"

	"github.com/kalik1/galleria/hub/internal/fetch"
	"github.com/kalik1/galleria/hub/internal/sources"
)

func testRepo(t *testing.T) string {
	t.Helper()
	fetch.AllowLoopback = true
	dir := t.TempDir()
	for _, v := range []string{"1.0.0", "1.1.0", "2.0.0-rc.1"} {
		ch := &chart.Chart{
			Metadata: &chart.Metadata{APIVersion: "v2", Name: "shop", Version: v, AppVersion: "9"},
			Raw:      []*chart.File{{Name: "values.yaml", Data: []byte("# How many\nreplicas: 1\n")}},
			Values:   map[string]any{"replicas": 1},
			Schema:   []byte(`{"type":"object","properties":{"replicas":{"type":"integer"}}}`),
			Files:    []*chart.File{{Name: "README.md", Data: []byte("# Shop")}, {Name: "crds/w.yaml", Data: []byte("apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nmetadata:\n  name: widgets.shop.io\n")}},
			Templates: []*chart.File{
				{Name: "templates/cm.yaml", Data: []byte("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: {{ .Release.Name }}\n  namespace: {{ .Release.Namespace }}\ndata:\n  r: {{ .Values.replicas | quote }}\n  monitor: {{ .Capabilities.APIVersions.Has \"monitoring.coreos.com/v1\" | quote }}\n")},
				{Name: "templates/NOTES.txt", Data: []byte("Open {{ .Release.Name }}")},
			},
		}
		if _, err := chartutil.Save(ch, dir); err != nil {
			t.Fatal(err)
		}
	}
	idx, err := repo.IndexDirectory(dir, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := idx.WriteFile(filepath.Join(dir, "index.yaml"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "shop-1.1.0.tgz")); err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(http.FileServer(http.Dir(dir)))
	t.Cleanup(s.Close)
	return s.URL
}

func TestInspectAndRender(t *testing.T) {
	u := testRepo(t)
	c := &Client{}
	ctx := context.Background()
	ch, err := c.Load(ctx, Ref{RepoURL: u, Chart: "shop"})
	if err != nil {
		t.Fatal(err)
	}
	d := Inspect(ch, true)
	if d.Version != "1.1.0" {
		t.Errorf("the newest stable is %s", d.Version)
	}
	if !strings.Contains(d.Values, "# How many") || d.Readme != "# Shop" || d.Schema == "" || len(d.CRDs) != 1 || d.CRDs[0] != "widgets.shop.io" {
		t.Errorf("details = %+v", d)
	}
	r, err := Render(ctx, ch, RenderOptions{Release: "s", Namespace: "n", Values: map[string]any{"replicas": 3}, APIVersions: []string{"monitoring.coreos.com/v1"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"name: s", "namespace: n", `r: "3"`, `monitor: "true"`, "widgets.shop.io"} {
		if !strings.Contains(r.Manifest, want) {
			t.Errorf("the manifest lacks %q:\n%s", want, r.Manifest)
		}
	}
	if r.Notes != "Open s" {
		t.Errorf("notes = %q", r.Notes)
	}
	if _, err := Render(ctx, ch, RenderOptions{Values: map[string]any{"replicas": "many"}}); err == nil {
		t.Error("values against the schema were accepted")
	}
	if _, err := c.Load(ctx, Ref{RepoURL: u, Chart: "shop", Version: "9.9.9"}); err == nil {
		t.Error("a missing version was found")
	}
	vs, err := c.Versions(ctx, Ref{RepoURL: u, Chart: "shop"})
	if err != nil || len(vs) != 3 || vs[0].Version != "2.0.0-rc.1" {
		t.Errorf("versions = %v, %v", vs, err)
	}
}

func TestOCIRef(t *testing.T) {
	for _, c := range []struct{ repo, chart, want string }{
		{"oci://ghcr.io/org/charts", "shop", "ghcr.io/org/charts/shop"},
		{"oci://ghcr.io/org/charts/shop", "shop", "ghcr.io/org/charts/shop"},
		{"oci://ghcr.io/org/charts/", "shop", "ghcr.io/org/charts/shop"},
		{"oci://ghcr.io/org/workshop", "shop", "ghcr.io/org/workshop/shop"},
	} {
		if got := ociRef(Ref{RepoURL: c.repo, Chart: c.chart}); got != c.want {
			t.Errorf("%s + %s = %s", c.repo, c.chart, got)
		}
	}
}

func TestParseValues(t *testing.T) {
	if v, err := ParseValues(""); err != nil || v == nil {
		t.Error(v, err)
	}
	if _, err := ParseValues("a: [1"); err == nil {
		t.Error("broken YAML was accepted")
	}
}

// A registry with one chart, its versions and their dates; with a password it
// answers the user "me" only. It fails the test when a chart itself is
// downloaded, and keeps what was asked for.
func testRegistry(t *testing.T, created map[string]string, password string) (*httptest.Server, string, *sync.Map) {
	t.Helper()
	blobs := map[string][]byte{}
	put := func(b []byte) map[string]any {
		d := fmt.Sprintf("sha256:%x", sha256.Sum256(b))
		blobs[d] = b
		return map[string]any{"digest": d, "size": len(b)}
	}
	manifests := map[string][]byte{}
	layer := put([]byte("the chart"))
	layer["mediaType"] = registry.ChartLayerMediaType
	for v, at := range created {
		cfg, _ := json.Marshal(map[string]string{"apiVersion": "v2", "name": "shop", "version": v})
		config := put(cfg)
		config["mediaType"] = registry.ConfigMediaType
		m := map[string]any{"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json", "config": config, "layers": []any{layer}}
		if at != "" {
			m["annotations"] = map[string]string{"org.opencontainers.image.created": at}
		}
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		manifests[v] = b
		manifests[fmt.Sprintf("sha256:%x", sha256.Sum256(b))] = b
	}
	asked := &sync.Map{}
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		what := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		user, given, ok := r.BasicAuth()
		if ok {
			asked.Store("login", true)
		}
		if password != "" && (user != "me" || given != password) {
			w.Header().Set("WWW-Authenticate", `Basic realm="charts"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/tags/list"):
			tags := []string{}
			for v := range created {
				tags = append(tags, v)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "charts/shop", "tags": tags})
		case strings.Contains(r.URL.Path, "/manifests/") && manifests[what] != nil:
			asked.Store(what, true)
			b := manifests[what]
			w.Header().Set("Content-Type", "application/vnd.oci.image.manifest.v1+json")
			w.Header().Set("Docker-Content-Digest", fmt.Sprintf("sha256:%x", sha256.Sum256(b)))
			w.Header().Set("Content-Length", fmt.Sprint(len(b)))
			if r.Method != http.MethodHead {
				_, _ = w.Write(b)
			}
		case strings.Contains(r.URL.Path, "/blobs/") && blobs[what] != nil:
			if what == layer["digest"] {
				t.Error("the chart itself was downloaded")
			}
			_, _ = w.Write(blobs[what])
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(s.Close)
	return s, strings.TrimPrefix(s.URL, "https://") + "/charts", asked
}

func TestDatesOfARegistry(t *testing.T) {
	s, at, asked := testRegistry(t, map[string]string{
		"7.0.2":  "2026-03-02T10:00:00Z",
		"2.5.0":  "",
		"0.21.4": "2026-09-20T12:00:00Z",
		"0.21.3": "2026-09-19T12:00:00Z",
	}, "")
	at += "/shop"
	rc, err := registry.NewClient(registry.ClientOptWriter(io.Discard), registry.ClientOptHTTPClient(s.Client()), registry.ClientOptCredentialsFile("/nonexistent"))
	if err != nil {
		t.Fatal(err)
	}
	list := func() []Version {
		return []Version{{Version: "9.0.0-rc.1"}, {Version: "7.0.2"}, {Version: "2.5.0"}, {Version: "0.21.4"}, {Version: "0.21.3"}}
	}
	vs := list()
	date(rc, at, "0.21.4", vs)
	for i, want := range []string{"", "2026-03-02T10:00:00Z", "", "2026-09-20T12:00:00Z", ""} {
		if vs[i].Created != want {
			t.Errorf("%s: %q, not %q", vs[i].Version, vs[i].Created, want)
		}
	}
	if _, ok := asked.Load("0.21.3"); ok {
		t.Error("a version below the one in use was asked for")
	}
	// Nothing above it, or no version at all: no request.
	asked.Clear()
	for _, v := range []string{"7.0.2", "", "1.x"} {
		date(rc, at, v, list())
	}
	asked.Range(func(k, _ any) bool {
		t.Errorf("%v was asked for", k)
		return true
	})
}

func TestLoginOfAPrivateRegistry(t *testing.T) {
	fetch.AllowLoopback = true
	s, at, asked := testRegistry(t, map[string]string{
		"1.1.0": "2026-09-20T12:00:00Z",
		"1.0.0": "2026-08-20T12:00:00Z",
	}, "secret")
	source := func(name, url string) *unstructured.Unstructured {
		return &unstructured.Unstructured{Object: map[string]any{
			"apiVersion": "galleria.magesgate.com/v1alpha1", "kind": "Source",
			"metadata": map[string]any{"name": name},
			"spec": map[string]any{
				"type": "OCIRegistry", "url": url, "secretRef": map[string]any{"name": "source-shop"},
				"caBundle": string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: s.Certificate().Raw})),
			},
		}}
	}
	gvr := schema.GroupVersionResource{Group: "galleria.magesgate.com", Version: "v1alpha1", Resource: "sources"}
	c := &Client{Reader: &sources.Reader{
		Dynamic: dynfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
			map[schema.GroupVersionResource]string{gvr: "SourceList"},
			source("shop", "oci://"+at), source("other", "oci://"+at+"/other")),
		Kube: fake.NewClientset(&corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: "source-shop", Namespace: "galleria"},
			Data:       map[string][]byte{"username": []byte("me"), "password": []byte("secret")},
		}),
		Namespace: "galleria",
	}}
	ref := Ref{RepoURL: "oci://" + at, Chart: "shop", Version: "1.0.0"}

	// Another address's login is not sent here.
	ref.Source = "other"
	if _, err := c.Versions(context.Background(), ref); err == nil || !strings.Contains(err.Error(), "source other is") {
		t.Fatalf("the login of another address: %v", err)
	}
	if _, ok := asked.Load("login"); ok {
		t.Fatal("a login was sent")
	}

	ref.Source = "shop"
	vs, err := c.Versions(context.Background(), ref)
	if err != nil {
		t.Fatal(err)
	}
	want := []Version{{Version: "1.1.0", Created: "2026-09-20T12:00:00Z"}, {Version: "1.0.0", Created: "2026-08-20T12:00:00Z"}}
	if len(vs) != 2 || vs[0] != want[0] || vs[1] != want[1] {
		t.Fatalf("%+v", vs)
	}
}
