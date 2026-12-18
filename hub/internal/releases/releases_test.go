package releases

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	"k8s.io/apiserver/pkg/authentication/user"
	"k8s.io/client-go/rest"
)

// encoded is a release as Helm's Secret driver stores it.
func encoded(t *testing.T, name, ns string) string {
	r := &release.Release{Name: name, Namespace: ns, Version: 1, Info: &release.Info{Status: release.StatusDeployed}, Chart: &chart.Chart{Metadata: &chart.Metadata{Name: "shop", Version: "1.0.0"}}}
	b, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	_, _ = w.Write(b)
	_ = w.Close()
	return base64.StdEncoding.EncodeToString([]byte(base64.StdEncoding.EncodeToString(buf.Bytes())))
}

// apiServer answers like an API server to a user who may list the Secrets
// of the namespace "mine" only.
func apiServer(t *testing.T) (*rest.Config, *[]string) {
	var (
		mu  sync.Mutex
		who []string
	)
	forbidden := func(w http.ResponseWriter, what string) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"%s is forbidden"}`, what)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/v1/") {
			// Discovery: counted apart.
		} else {
			mu.Lock()
			who = append(who, r.Header.Get("Impersonate-User")+" "+strings.Join(r.Header.Values("Impersonate-Group"), ","))
			mu.Unlock()
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/version":
			_, _ = w.Write([]byte(`{"major":"1","minor":"33","gitVersion":"v1.33.0"}`))
			return
		case "/api":
			_, _ = w.Write([]byte(`{"kind":"APIVersions","versions":["v1"]}`))
			return
		case "/apis":
			_, _ = w.Write([]byte(`{"kind":"APIGroupList","apiVersion":"v1","groups":[]}`))
			return
		case "/api/v1":
			_, _ = w.Write([]byte(`{"kind":"APIResourceList","groupVersion":"v1","resources":[{"name":"secrets","namespaced":true,"kind":"Secret","verbs":["get","list"]},{"name":"namespaces","namespaced":false,"kind":"Namespace","verbs":["get","list"]}]}`))
			return
		case "/api/v1/secrets":
			forbidden(w, "secrets")
		case "/api/v1/namespaces":
			_, _ = w.Write([]byte(`{"kind":"NamespaceList","apiVersion":"v1","metadata":{},"items":[{"metadata":{"name":"mine"}},{"metadata":{"name":"theirs"}}]}`))
		case "/api/v1/namespaces/mine/secrets":
			fmt.Fprintf(w, `{"kind":"SecretList","apiVersion":"v1","metadata":{},"items":[{"metadata":{"name":"sh.helm.release.v1.shop.v1","namespace":"mine","labels":{"owner":"helm","name":"shop","status":"deployed","version":"1"}},"type":"helm.sh/release.v1","data":{"release":"%s"}}]}`, encoded(t, "shop", "mine"))
		case "/api/v1/namespaces/theirs/secrets":
			forbidden(w, "secrets")
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return &rest.Config{Host: srv.URL}, &who
}

func TestListAllowedFallsBackToTheUsersNamespaces(t *testing.T) {
	cfg, who := apiServer(t)
	e := &Engine{Config: cfg}
	u := &user.DefaultInfo{Name: "alice", Groups: []string{"team"}}
	l, partial, err := e.ListAllowed(context.Background(), u)
	if err != nil {
		t.Fatal(err)
	}
	if !partial || len(l) != 1 || l[0].Name != "shop" || l[0].Namespace != "mine" || l[0].Chart != "shop" {
		t.Fatalf("partial=%v list=%+v", partial, l)
	}
	// Every call acted as alice: the hub added no right of its own.
	for _, w := range *who {
		if w != "alice team" {
			t.Fatalf("a call was made as %q", w)
		}
	}
	// A namespace that refused is not asked again within the minute.
	n := len(*who)
	if _, _, err := e.ListAllowed(context.Background(), u); err != nil {
		t.Fatal(err)
	}
	if got := len(*who) - n; got != 3 {
		t.Errorf("second listing made %d calls, want 3 (all, namespaces, mine)", got)
	}
}

func TestAsRefusesNoCaller(t *testing.T) {
	if _, err := As(&rest.Config{}, &user.DefaultInfo{}); err == nil {
		t.Fatal("a call without a user must not act as the hub")
	}
	c, err := As(&rest.Config{}, &user.DefaultInfo{Name: "bob", UID: "1", Groups: []string{"g"}, Extra: map[string][]string{"x": {"y"}}})
	if err != nil {
		t.Fatal(err)
	}
	if c.Impersonate.UserName != "bob" || len(c.Impersonate.Groups) != 1 || c.Impersonate.Extra != nil || c.Impersonate.UID != "" {
		t.Errorf("impersonation = %+v", c.Impersonate)
	}
}
