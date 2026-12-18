package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apiserver/pkg/authentication/user"
	"k8s.io/apiserver/pkg/endpoints/request"

	"github.com/kalik1/galleria/hub/internal/releases"
)

// The namespace controller lists every namespaced resource that announces
// delete: an answer it cannot read leaves namespaces Terminating forever.
func TestReleasesAreReadableAndNotCollected(t *testing.T) {
	for _, l := range [][]releases.Summary{nil, {{Name: "shop", Namespace: "web"}}} {
		b, err := json.Marshal(releaseList(l))
		if err != nil {
			t.Fatal(err)
		}
		var u unstructured.UnstructuredList
		if err := u.UnmarshalJSON(b); err != nil {
			t.Fatalf("%s: %v", b, err)
		}
		if len(u.Items) != len(l) || u.GetKind() != "ReleaseList" {
			t.Errorf("read back %s", b)
		}
		if len(l) == 1 && (u.Items[0].GetName() != "shop" || u.Items[0].GetNamespace() != "web" || u.Items[0].GetKind() != "Release") {
			t.Errorf("item %v", u.Items[0].Object)
		}
	}
	for _, r := range Resources() {
		if slices.Contains(r.Verbs, "delete") || slices.Contains(r.Verbs, "deletecollection") {
			t.Errorf("%s announces %v", r.Name, r.Verbs)
		}
	}
}

// Catalogs, charts and repositories are cluster-scoped: under a namespace
// path, which a RoleBinding authorizes, the hub does not serve them.
func TestClusterResourcesAreNotServedInANamespace(t *testing.T) {
	a := &API{}
	for _, res := range []string{"catalogs", "charts", "repositories"} {
		r := httptest.NewRequest(http.MethodPost, "/apis/hub.galleria.magesgate.com/v1alpha1/namespaces/team-a/"+res+"/prod", strings.NewReader("{}"))
		ctx := request.WithRequestInfo(r.Context(), &request.RequestInfo{IsResourceRequest: true, Verb: "create", Namespace: "team-a", Resource: res, Name: "prod"})
		ctx = request.WithUser(ctx, &user.DefaultInfo{Name: "tenant"})
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r.WithContext(ctx))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s under a namespace: %d %s", res, w.Code, w.Body)
		}
	}
}
