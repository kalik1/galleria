package charts

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/chartutil"
	"helm.sh/helm/v3/pkg/repo"

	"github.com/kalik1/galleria/hub/internal/fetch"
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
