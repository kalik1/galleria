package releases

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apiserver/pkg/authentication/user"
	"k8s.io/client-go/rest"
)

const manifestOf = `---
apiVersion: v1
kind: ConfigMap
metadata:
  name: web
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: db
`

const keptOf = `---
apiVersion: v1
kind: ConfigMap
metadata:
  name: web
  annotations:
    helm.sh/resource-policy: keep
`

// Helm looks for its policy on the document, not on what a List holds.
const listOf = `---
apiVersion: v1
kind: List
items:
- apiVersion: v1
  kind: ConfigMap
  metadata:
    name: web
    annotations:
      helm.sh/resource-policy: keep
`

// cluster is an API server with one release, shop/shop, of the config maps
// web and db. It remembers every write.
type cluster struct {
	mu       sync.Mutex
	manifest string
	// live are the config maps' metadata by name; absent ones are not found.
	live map[string]string
	// broken are the config maps whose reading fails, with the answer's code.
	broken map[string]int
	// hook adds one that runs before and after a delete.
	hook bool
	// apps are Argo CD's Applications, as JSON; asked, when they fail.
	apps  string
	asked int
	// served: Argo CD's API is there, whoever may use it.
	served bool
	// forgotten leaves the objects and no record of the release.
	forgotten bool
	writes    []string
}

func (c *cluster) record(t *testing.T) string {
	r := &release.Release{
		Name: "shop", Namespace: "shop", Version: 1, Manifest: c.manifest,
		Info:  &release.Info{Status: release.StatusDeployed},
		Chart: &chart.Chart{Metadata: &chart.Metadata{Name: "shop", Version: "1.0.0"}},
	}
	if c.hook {
		r.Hooks = []*release.Hook{{
			Name: "farewell", Kind: "ConfigMap", Path: "shop/templates/farewell.yaml",
			Manifest: "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: farewell\n",
			Events:   []release.HookEvent{release.HookPreDelete, release.HookPostDelete},
		}}
	}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	_, _ = w.Write(b)
	_ = w.Close()
	data := base64.StdEncoding.EncodeToString([]byte(base64.StdEncoding.EncodeToString(buf.Bytes())))
	return fmt.Sprintf(`{"kind":"Secret","apiVersion":"v1","metadata":{"name":"sh.helm.release.v1.shop.v1","namespace":"shop","labels":{"owner":"helm","name":"shop","status":"deployed","version":"1"}},"type":"helm.sh/release.v1","data":{"release":"%s"}}`, data)
}

func (c *cluster) start(t *testing.T) *Engine {
	status := func(w http.ResponseWriter, code int, reason string) {
		w.WriteHeader(code)
		fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"%s","code":%d,"message":"%s"}`, reason, code, reason)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c.mu.Lock()
		defer c.mu.Unlock()
		if r.Method != http.MethodGet {
			c.writes = append(c.writes, r.Method+" "+strings.TrimPrefix(r.URL.Path, "/api/v1/namespaces/shop/"))
		}
		w.Header().Set("Content-Type", "application/json")
		const secrets, maps = "/api/v1/namespaces/shop/secrets", "/api/v1/namespaces/shop/configmaps/"
		switch p := r.URL.Path; {
		case p == "/version":
			_, _ = w.Write([]byte(`{"major":"1","minor":"33","gitVersion":"v1.33.0"}`))
		case p == "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":["v1"]}`))
		case p == "/apis":
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","apiVersion":"v1","groups":[]}`))
		case p == "/api/v1":
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"secrets","namespaced":true,"kind":"Secret","verbs":["get","list","delete","update"]},{"name":"configmaps","namespaced":true,"kind":"ConfigMap","verbs":["get","list","create","delete","patch"]}]}`))
		case p == "/apis/argoproj.io/v1alpha1" && c.served:
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","apiVersion":"v1","groupVersion":"argoproj.io/v1alpha1","resources":[{"name":"applications","namespaced":true,"kind":"Application","verbs":["get","list"]}]}`))
		case p == "/apis/argoproj.io/v1alpha1/applications" && c.asked != 0:
			status(w, c.asked, map[int]string{http.StatusForbidden: "Forbidden"}[c.asked])
		case p == "/apis/argoproj.io/v1alpha1/applications" && c.apps != "":
			fmt.Fprintf(w, `{"kind":"ApplicationList","apiVersion":"argoproj.io/v1alpha1","metadata":{},"items":[%s]}`, c.apps)
		case c.forgotten && p == secrets:
			_, _ = w.Write([]byte(`{"kind":"SecretList","apiVersion":"v1","metadata":{},"items":[]}`))
		case c.forgotten && strings.HasPrefix(p, secrets+"/"):
			status(w, http.StatusNotFound, "NotFound")
		case p == secrets:
			fmt.Fprintf(w, `{"kind":"SecretList","apiVersion":"v1","metadata":{},"items":[%s]}`, c.record(t))
		case strings.HasPrefix(p, secrets+"/"):
			_, _ = w.Write([]byte(c.record(t)))
		case strings.HasPrefix(p, maps):
			name := strings.TrimPrefix(p, maps)
			if code := c.broken[name]; code != 0 {
				status(w, code, "Broken")
				return
			}
			more, ok := c.live[name]
			if !ok {
				status(w, http.StatusNotFound, "NotFound")
				return
			}
			fmt.Fprintf(w, `{"kind":"ConfigMap","apiVersion":"v1","metadata":{"name":"%s","namespace":"shop"%s}}`, name, more)
		default:
			status(w, http.StatusNotFound, "NotFound")
		}
	}))
	t.Cleanup(srv.Close)
	return &Engine{Config: &rest.Config{Host: srv.URL}}
}

const (
	own      = `,"annotations":{"meta.helm.sh/release-name":"shop","meta.helm.sh/release-namespace":"shop"}`
	tracked  = `,"annotations":{"meta.helm.sh/release-name":"shop","meta.helm.sh/release-namespace":"shop","argocd.argoproj.io/tracking-id":"store:/ConfigMap:shop/web"}`
	labelled = `,"labels":{"argocd.argoproj.io/instance":"store"}`
	charts   = `,"labels":{"app.kubernetes.io/instance":"shop"},"annotations":{"meta.helm.sh/release-name":"shop","meta.helm.sh/release-namespace":"shop"}`
	// What an Argo CD that tracks by app.kubernetes.io/instance leaves.
	written    = `,"labels":{"app.kubernetes.io/instance":"shop"},"annotations":{"meta.helm.sh/release-name":"shop","meta.helm.sh/release-namespace":"shop"},"managedFields":[{"manager":"helm","operation":"Update","apiVersion":"v1"},{"manager":"argocd-controller","operation":"Update","apiVersion":"v1"}]`
	writtenOld = `,"managedFields":[{"manager":"argocd-application-controller","operation":"Update","apiVersion":"v1"}]`
	byHelm     = `,"annotations":{"meta.helm.sh/release-name":"shop","meta.helm.sh/release-namespace":"shop"},"managedFields":[{"manager":"helm","operation":"Update","apiVersion":"v1"},{"manager":"argocd-server","operation":"Update","apiVersion":"v1"}]`
	another    = `,"annotations":{"meta.helm.sh/release-name":"shop2","meta.helm.sh/release-namespace":"shop"}`
	elsewhere  = `,"annotations":{"meta.helm.sh/release-name":"shop","meta.helm.sh/release-namespace":"other"}`
)

var alice = &user.DefaultInfo{Name: "alice"}

func TestUninstallAsksWhoManagesTheObjects(t *testing.T) {
	for name, c := range map[string]struct {
		manifest string
		live     map[string]string
		broken   map[string]int
		// refused is a part of the message; empty when the uninstall runs.
		refused  string
		conflict bool
	}{
		"its own":                      {live: map[string]string{"web": own, "db": own}},
		"gone already":                 {live: map[string]string{}},
		"the label charts set":         {live: map[string]string{"web": charts, "db": charts}},
		"one tracked by Argo CD":       {live: map[string]string{"web": tracked, "db": own}, refused: "the Argo CD application store manages what it installed (configmaps/web)", conflict: true},
		"Argo CD's own label":          {live: map[string]string{"web": own, "db": labelled}, refused: "the Argo CD application store", conflict: true},
		"one Argo CD wrote":            {live: map[string]string{"web": written, "db": own}, refused: "because Argo CD manages what it installed (configmaps/web)", conflict: true},
		"one an older Argo CD wrote":   {live: map[string]string{"web": own, "db": writtenOld}, refused: "because Argo CD manages", conflict: true},
		"what others wrote":            {live: map[string]string{"web": byHelm, "db": own}},
		"another release":              {live: map[string]string{"web": another, "db": own}, refused: "the Helm release shop/shop2", conflict: true},
		"the name in other namespaces": {live: map[string]string{"web": elsewhere, "db": own}, refused: "the Helm release other/shop", conflict: true},
		"one it may not read":          {live: map[string]string{"db": own}, broken: map[string]int{"web": http.StatusForbidden}, refused: "to see who manages it"},
		"one that fails":               {live: map[string]string{"db": own}, broken: map[string]int{"web": http.StatusInternalServerError}, refused: "to see who manages it"},
		"a kind that is gone":          {manifest: manifestOf + "---\napiVersion: v1\nkind: Widget\nmetadata:\n  name: w\n", live: map[string]string{"web": own, "db": own}, refused: "reading what shop installed"},
		"a tracked one Helm keeps":     {manifest: keptOf, live: map[string]string{"web": tracked}},
		"kept, as Helm reads the word": {manifest: strings.Replace(keptOf, ": keep", `: " Keep"`, 1), live: map[string]string{"web": tracked}},
		"a tracked one in a List":      {manifest: listOf, live: map[string]string{"web": tracked}, refused: "the Argo CD application store manages what it installed (configmaps/web)", conflict: true},
	} {
		t.Run(name, func(t *testing.T) {
			cl := &cluster{manifest: c.manifest, live: c.live, broken: c.broken, hook: c.refused != ""}
			if cl.manifest == "" {
				cl.manifest = manifestOf
			}
			_, err := cl.start(t).Uninstall(alice, "shop", "shop", false)
			if c.refused == "" {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				if !slices.Contains(cl.writes, "DELETE secrets/sh.helm.release.v1.shop.v1") {
					t.Errorf("the release is still there: %v", cl.writes)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.refused) {
				t.Fatalf("err = %v, want one with %q", err, c.refused)
			}
			if apierrors.IsConflict(err) != c.conflict {
				t.Errorf("conflict = %v, want %v", !c.conflict, c.conflict)
			}
			if len(cl.writes) != 0 {
				t.Errorf("a refused uninstall wrote: %v", cl.writes)
			}
		})
	}
}

// An Argo CD that tracks by the label the chart sets itself is in sync
// without a write: only its Application knows what it deploys.
func TestAnApplicationThatLeavesNoMark(t *testing.T) {
	app := func(destination, kind, namespace string) string {
		return fmt.Sprintf(`{"kind":"Application","apiVersion":"argoproj.io/v1alpha1","metadata":{"name":"shop","namespace":"argocd"},"spec":{"destination":%s},"status":{"resources":[{"version":"v1","kind":"%s","namespace":"%s","name":"web","status":"Synced"}]}}`, destination, kind, namespace)
	}
	const local = `{"server":"https://kubernetes.default.svc","namespace":"shop"}`
	for name, c := range map[string]struct {
		apps    string
		asked   int
		served  bool
		refused string
		says    string
	}{
		"deploys one of them":        {apps: app(local, "ConfigMap", "shop"), refused: "the Argo CD application shop manages what it installed (configmaps/web)"},
		"by the cluster's name":      {apps: app(`{"name":"in-cluster"}`, "ConfigMap", "shop"), refused: "the application itself lists them"},
		"another kind":               {apps: app(local, "Service", "shop")},
		"in another namespace":       {apps: app(local, "ConfigMap", "other")},
		"in another cluster":         {apps: app(`{"server":"https://far.example"}`, "ConfigMap", "shop")},
		"in another cluster by name": {apps: app(`{"name":"far"}`, "ConfigMap", "shop")},
		"no Argo CD":                 {},
		"not for this user":          {asked: http.StatusForbidden, served: true, says: "was not checked"},
		"no Argo CD, and no right":   {asked: http.StatusForbidden},
		"no answer":                  {asked: http.StatusInternalServerError, refused: "reading the Argo CD applications"},
	} {
		t.Run(name, func(t *testing.T) {
			cl := &cluster{manifest: manifestOf, live: map[string]string{"web": charts, "db": charts}, apps: c.apps, asked: c.asked, served: c.served}
			said, err := cl.start(t).Uninstall(alice, "shop", "shop", false)
			if c.refused == "" {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				if c.says == "" && said != "" || !strings.Contains(said, c.says) {
					t.Errorf("said %q, want %q", said, c.says)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.refused) {
				t.Fatalf("err = %v, want one with %q", err, c.refused)
			}
			if len(cl.writes) != 0 {
				t.Errorf("wrote %v", cl.writes)
			}
		})
	}
}

// What the adoption by Argo CD ends with, and the way out of a refusal.
func TestForgettingATakenReleaseTouchesOnlyItsRecord(t *testing.T) {
	cl := &cluster{manifest: manifestOf, live: map[string]string{"web": tracked, "db": tracked}, hook: true}
	if _, err := cl.start(t).Uninstall(alice, "shop", "shop", true); err != nil {
		t.Fatal(err)
	}
	// No hook ran either: it would have made the config map farewell.
	if want := []string{"DELETE secrets/sh.helm.release.v1.shop.v1"}; !slices.Equal(cl.writes, want) {
		t.Errorf("writes = %v, want %v", cl.writes, want)
	}
}

func TestATakenReleaseIsNotChangedEither(t *testing.T) {
	ch := &chart.Chart{Metadata: &chart.Metadata{APIVersion: "v2", Name: "shop", Version: "2.0.0"}}
	for name, do := range map[string]func(*Engine) error{
		"upgrade": func(e *Engine) error {
			_, err := e.Upgrade(t.Context(), alice, ch, Change{Name: "shop", Namespace: "shop"})
			return err
		},
		"dry run": func(e *Engine) error {
			_, err := e.Upgrade(t.Context(), alice, ch, Change{Name: "shop", Namespace: "shop", DryRun: true})
			return err
		},
		"rollback": func(e *Engine) error { return e.Rollback(alice, "shop", "shop", 1) },
	} {
		// Helm would write over an object it keeps on an uninstall.
		for _, manifest := range []string{manifestOf, keptOf} {
			cl := &cluster{manifest: manifest, live: map[string]string{"web": tracked, "db": own}}
			if err := do(cl.start(t)); !apierrors.IsConflict(err) || !strings.Contains(err.Error(), "the Argo CD application store") {
				t.Errorf("%s: err = %v, want a conflict that names the application", name, err)
			}
			if len(cl.writes) != 0 {
				t.Errorf("%s: wrote %v", name, cl.writes)
			}
		}
	}
}

// shop is a chart of the config maps named.
func shop(names ...string) *chart.Chart {
	ch := &chart.Chart{Metadata: &chart.Metadata{APIVersion: "v2", Name: "shop", Version: "2.0.0"}}
	for _, n := range names {
		ch.Templates = append(ch.Templates, &chart.File{Name: "templates/" + n + ".yaml", Data: []byte("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: " + n + "\n")})
	}
	return ch
}

// After its record is forgotten, the objects still carry the release's
// name: Helm would take them back and write over what Argo CD runs.
func TestAnInstallTakesNothingBackFromItsManager(t *testing.T) {
	for _, dry := range []bool{false, true} {
		cl := &cluster{forgotten: true, live: map[string]string{"web": tracked}}
		_, err := cl.start(t).Install(t.Context(), alice, shop("web", "db"), Change{Name: "shop", Namespace: "shop", DryRun: dry})
		if !apierrors.IsConflict(err) || !strings.HasPrefix(err.Error(), "Managed elsewhere: shop was not installed, because the Argo CD application store manages what it would write (configmaps/web).") {
			t.Errorf("dry run %v: err = %v", dry, err)
		}
		if len(cl.writes) != 0 {
			t.Errorf("dry run %v: wrote %v", dry, cl.writes)
		}
	}
}

func TestAnUpgradeAddsNothingOfAnother(t *testing.T) {
	cl := &cluster{manifest: "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: web\n", live: map[string]string{"web": own, "db": tracked}}
	_, err := cl.start(t).Upgrade(t.Context(), alice, shop("web", "db"), Change{Name: "shop", Namespace: "shop"})
	if !apierrors.IsConflict(err) || !strings.Contains(err.Error(), "manages what it would write (configmaps/db). The release itself is in order: give the object another name") {
		t.Errorf("err = %v, want a conflict about db", err)
	}
	// Its record is a good one: nobody is told to drop it.
	if err != nil && strings.Contains(err.Error(), "Remove the Helm release") {
		t.Errorf("wrong advice: %v", err)
	}
	if len(cl.writes) != 0 {
		t.Errorf("wrote %v", cl.writes)
	}
}

// A good release that goes back to what it had before another took it.
func TestARollbackBringsNothingOfAnotherBack(t *testing.T) {
	cl := &cluster{live: map[string]string{"web": tracked}}
	cfg, err := cl.start(t).action(alice, "shop")
	if err != nil {
		t.Fatal(err)
	}
	g := newGuard(cfg, "shop", "shop", rolledBack)
	g.adds = true
	if err := g.recorded(manifestOf); !apierrors.IsConflict(err) || !strings.Contains(err.Error(), "manages what it would write (configmaps/web). The release itself is in order: go back to a revision without it.") {
		t.Errorf("err = %v", err)
	}
}

func TestWhatIsFreeGoesThroughUnchanged(t *testing.T) {
	for name, text := range map[string]string{
		"new and its own": manifestOf,
		"not to be built": "apiVersion: v1\nkind: Widget\nmetadata:\n  name: w\n",
	} {
		cl := &cluster{live: map[string]string{"web": own}}
		cfg, err := cl.start(t).action(alice, "shop")
		if err != nil {
			t.Fatal(err)
		}
		out, err := newGuard(cfg, "shop", "shop", installed).Run(bytes.NewBufferString(text))
		if err != nil || out.String() != text {
			t.Errorf("%s: err = %v, text = %q", name, err, out)
		}
	}
	// One that cannot be read is not free.
	cl := &cluster{broken: map[string]int{"web": http.StatusForbidden}}
	cfg, err := cl.start(t).action(alice, "shop")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := newGuard(cfg, "shop", "shop", installed).Run(bytes.NewBufferString(manifestOf)); err == nil {
		t.Error("an object that may not be read was taken for a free one")
	}
}
