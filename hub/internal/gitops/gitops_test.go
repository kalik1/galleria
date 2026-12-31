package gitops

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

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

func sh(t *testing.T, dir string, args ...string) string {
	t.Helper()
	c := exec.Command(args[0], args[1:]...)
	c.Dir = dir
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

// server is a real Git smart HTTP server with basic auth, over git's own backend.
func server(t *testing.T, seed bool) (string, string) {
	t.Helper()
	fetch.AllowLoopback = true
	root := t.TempDir()
	bare := filepath.Join(root, "gitops.git")
	sh(t, root, "git", "init", "-q", "--bare", bare)
	sh(t, bare, "git", "symbolic-ref", "HEAD", "refs/heads/main")
	sh(t, bare, "git", "config", "http.receivepack", "true")
	if seed {
		w := filepath.Join(root, "w")
		sh(t, root, "git", "clone", "-q", bare, w)
		sh(t, w, "git", "checkout", "-q", "-B", "main")
		if err := os.MkdirAll(filepath.Join(w, "clusters/lab/apps"), 0o755); err != nil {
			t.Fatal(err)
		}
		for p, c := range map[string]string{"README.md": "# hi\n", "clusters/lab/apps/shop.yaml": "kind: Application\n"} {
			if err := os.WriteFile(filepath.Join(w, p), []byte(c), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		sh(t, w, "git", "add", ".")
		sh(t, w, "git", "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "first")
		sh(t, w, "git", "push", "-q", "origin", "main")
	}
	core := sh(t, root, "git", "--exec-path")
	h := &cgi.Handler{Path: filepath.Join(core, "git-http-backend"), Env: []string{"GIT_PROJECT_ROOT=" + root, "GIT_HTTP_EXPORT_ALL=1", "REMOTE_USER=x"}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/v1/") {
			if r.Header.Get("Authorization") != "token s3cret" {
				w.WriteHeader(401)
				return
			}
			if r.Method == http.MethodGet {
				_, _ = w.Write([]byte(`[{"number":4,"title":"Add shop","html_url":"http://forge/pulls/4","user":{"login":"alice"},"base":{"ref":"main"}},{"number":5,"title":"Elsewhere","base":{"ref":"dev"}}]`))
				return
			}
			w.WriteHeader(201)
			_, _ = w.Write([]byte(`{"html_url":"http://forge/pulls/1"}`))
			return
		}
		if _, p, _ := r.BasicAuth(); p != "s3cret" {
			w.Header().Set("WWW-Authenticate", "Basic")
			w.WriteHeader(401)
			return
		}
		h.ServeHTTP(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv.URL + "/gitops.git", bare
}

func service(t *testing.T, spec map[string]any, password string) *Service {
	t.Helper()
	spec["secretRef"] = map[string]any{"name": "cred"}
	o := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "galleria.magesgate.com/v1alpha1", "kind": "GitTarget",
		"metadata": map[string]any{"name": "lab"}, "spec": spec}}
	dyn := dynfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(),
		map[schema.GroupVersionResource]string{{Group: "galleria.magesgate.com", Version: "v1alpha1", Resource: "gittargets"}: "GitTargetList"}, o)
	kube := fake.NewClientset(&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "cred", Namespace: "galleria"}, Data: map[string][]byte{"password": []byte(password)}})
	return &Service{Reader: &sources.Reader{Dynamic: dyn, Kube: kube, Namespace: "galleria"}}
}

func p(s string) *string { return &s }

func TestReadAndCommit(t *testing.T) {
	u, bare := server(t, true)
	s := service(t, map[string]any{"url": u, "path": "clusters/lab"}, "s3cret")
	ctx := context.Background()
	tree, err := s.Read(ctx, "lab")
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.Files) != 1 || tree.Files[0].Path != "clusters/lab/apps/shop.yaml" || len(tree.Log) != 1 {
		t.Fatalf("tree = %+v", tree)
	}
	res, err := s.Commit(ctx, "lab", "alice", CommitRequest{Message: "Install blog", Changes: []Change{
		{Path: "clusters/lab/apps/blog.yaml", Content: p("kind: Application\nname: blog\n")},
		{Path: "clusters/lab/apps/shop.yaml", Content: nil, Base: p("kind: Application\n"), Check: true},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if got := sh(t, bare, "git", "log", "-1", "--format=%H %an <%ae> %cn %s", "main"); got != res.SHA+" alice <alice@kubernetes.invalid> Galleria Install blog" {
		t.Errorf("log = %s", got)
	}
	if got := sh(t, bare, "git", "ls-tree", "-r", "--name-only", "main"); got != "README.md\nclusters/lab/apps/blog.yaml" {
		t.Errorf("files = %s", got)
	}
	// The same again changes nothing.
	res, err = s.Commit(ctx, "lab", "alice", CommitRequest{Message: "again", Changes: []Change{{Path: "clusters/lab/apps/blog.yaml", Content: p("kind: Application\nname: blog\n")}}})
	if err != nil || !res.Unchanged {
		t.Errorf("again = %+v, %v", res, err)
	}
	// A file that moved on is not overwritten.
	_, err = s.Commit(ctx, "lab", "bob", CommitRequest{Message: "stale", Changes: []Change{{Path: "clusters/lab/apps/blog.yaml", Content: p("x"), Base: p("old"), Check: true}}})
	if !errors.Is(err, ErrConflict) {
		t.Errorf("stale = %v", err)
	}
}

// A repository older than Galleria: many files, and links between them.
func TestReadLargeWithLinks(t *testing.T) {
	u, bare := server(t, true)
	w := filepath.Join(t.TempDir(), "w")
	sh(t, filepath.Dir(w), "git", "clone", "-q", bare, w)
	dir := filepath.Join(w, "clusters/lab/values")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := range 600 {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%03d.yaml", i)), []byte("a: 1\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("000.yaml", filepath.Join(dir, "link.yaml")); err != nil {
		t.Fatal(err)
	}
	sh(t, w, "git", "add", ".")
	sh(t, w, "git", "-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qm", "many")
	sh(t, w, "git", "push", "-q", "origin", "main")
	tree, err := service(t, map[string]any{"url": u, "path": "clusters/lab"}, "s3cret").Read(context.Background(), "lab")
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.Files) != 601 || len(tree.Skipped) != 1 || tree.Skipped[0] != "clusters/lab/values/link.yaml" {
		t.Errorf("%d files, skipped %v", len(tree.Files), tree.Skipped)
	}
}

func TestPullRequest(t *testing.T) {
	u, bare := server(t, true)
	s := service(t, map[string]any{"url": u, "provider": "Gitea", "mode": "PullRequest"}, "s3cret")
	res, err := s.Commit(context.Background(), "lab", "alice", CommitRequest{Message: "Update shop to 2.0", Changes: []Change{{Path: "a.yaml", Content: p("a: 1\n")}}})
	if err != nil {
		t.Fatal(err)
	}
	if res.PullRequest != "http://forge/pulls/1" || !strings.HasPrefix(res.Branch, "galleria/update-shop-to-2-0-") {
		t.Errorf("res = %+v", res)
	}
	if got := sh(t, bare, "git", "log", "--format=%s", "main"); got != "first" {
		t.Errorf("main moved: %s", got)
	}
	sh(t, bare, "git", "rev-parse", res.Branch)
	tree, err := s.Read(context.Background(), "lab")
	if err != nil {
		t.Fatal(err)
	}
	if len(tree.Pulls) != 1 || tree.Pulls[0].Number != 4 || tree.Pulls[0].Author != "alice" {
		t.Errorf("pulls = %+v %s", tree.Pulls, tree.PullsError)
	}
	// A target that asks for review is never committed to directly.
	for _, mode := range []string{ModeDirect, "direct", "x"} {
		if _, err := s.Commit(context.Background(), "lab", "alice", CommitRequest{Message: "Sneak", Mode: mode, Changes: []Change{{Path: "b.yaml", Content: p("b: 1\n")}}}); err == nil {
			t.Errorf("mode %q was accepted", mode)
		}
	}
	if got := sh(t, bare, "git", "log", "--format=%s", "main"); got != "first" {
		t.Errorf("main moved: %s", got)
	}
}

func TestEmptyRepository(t *testing.T) {
	u, bare := server(t, false)
	s := service(t, map[string]any{"url": u, "mode": "PullRequest"}, "s3cret")
	tree, err := s.Read(context.Background(), "lab")
	if err != nil || !tree.Empty {
		t.Fatalf("tree = %+v, %v", tree, err)
	}
	if _, err := s.Commit(context.Background(), "lab", "alice", CommitRequest{Message: "First", Changes: []Change{{Path: "a.yaml", Content: p("a: 1\n")}}}); err != nil {
		t.Fatal(err)
	}
	if got := sh(t, bare, "git", "log", "--format=%s", "main"); got != "First" {
		t.Errorf("log = %s", got)
	}
}

func TestRefusals(t *testing.T) {
	u, _ := server(t, true)
	ctx := context.Background()
	if _, err := service(t, map[string]any{"url": u}, "wrong").Read(ctx, "lab"); err == nil || strings.Contains(err.Error(), "wrong") {
		t.Errorf("bad credentials: %v", err)
	}
	if _, err := service(t, map[string]any{"url": u, "branch": "nope"}, "s3cret").Read(ctx, "lab"); err == nil || !strings.Contains(err.Error(), "no branch") {
		t.Errorf("bad branch: %v", err)
	}
	for _, bad := range []string{"file:///etc", "/etc", "git://h/x", "https://u:pw@h/x"} {
		if _, err := service(t, map[string]any{"url": bad}, "s3cret").Read(ctx, "lab"); err == nil {
			t.Errorf("%s was accepted", bad)
		}
	}
	for _, path := range []string{"../x", "clusters/lab/../../x", ".github/workflows/x.yml", "other/x", "", "clusters/lab/.git/config", "clusters/lab/.gitlab-ci.yml"} {
		if _, err := safePath("clusters/lab", path); err == nil {
			t.Errorf("%q was accepted", path)
		}
	}
	if _, err := safePath("", ".github/workflows/x.yml"); err == nil {
		t.Error("a workflow was accepted")
	}
	if _, err := hostKeys(nil); err == nil {
		t.Error("ssh without known hosts was accepted")
	}
}

func TestBranchName(t *testing.T) {
	got := BranchName("  Update  Shop: to 2.0! ", time.Date(2026, 12, 17, 1, 2, 3, 0, time.UTC))
	if got != "galleria/update-shop-to-2-0-20261217-010203" {
		t.Error(got)
	}
}
