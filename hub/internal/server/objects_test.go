package server

import (
	"encoding/json"
	"slices"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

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
