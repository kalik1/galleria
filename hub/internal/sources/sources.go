// Package sources reads Galleria's own objects: the Sources the store shows
// and the GitTargets installs are written to, with their credentials from
// Secrets of the hub's namespace.
package sources

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
)

// Group is the group of Galleria's objects.
const Group = "galleria.magesgate.com"

var (
	sourceGVR = schema.GroupVersionResource{Group: Group, Version: "v1alpha1", Resource: "sources"}
	targetGVR = schema.GroupVersionResource{Group: Group, Version: "v1alpha1", Resource: "gittargets"}
)

// SecretRef names a Secret of the hub's namespace.
type SecretRef struct {
	Name string `json:"name"`
}

// Source types.
const (
	TypeArtifactHub = "ArtifactHub"
	TypeHelm        = "HelmRepository"
	TypeOCI         = "OCIRegistry"
)

// Source is where the store's applications come from.
type Source struct {
	Name string     `json:"name"`
	Spec SourceSpec `json:"spec"`
}

// SourceSpec is a Source's spec.
type SourceSpec struct {
	Type                  string     `json:"type"`
	DisplayName           string     `json:"displayName,omitempty"`
	URL                   string     `json:"url"`
	Charts                []string   `json:"charts,omitempty"`
	SecretRef             *SecretRef `json:"secretRef,omitempty"`
	CABundle              string     `json:"caBundle,omitempty"`
	InsecureSkipTLSVerify bool       `json:"insecureSkipTLSVerify,omitempty"`
	Disabled              bool       `json:"disabled,omitempty"`
}

// GitTarget is a place in a Git repository installs are written to.
type GitTarget struct {
	Name string        `json:"name"`
	Spec GitTargetSpec `json:"spec"`
}

// GitTargetSpec is a GitTarget's spec.
type GitTargetSpec struct {
	URL                   string     `json:"url"`
	Branch                string     `json:"branch,omitempty"`
	Path                  string     `json:"path,omitempty"`
	Provider              string     `json:"provider,omitempty"`
	APIURL                string     `json:"apiURL,omitempty"`
	Mode                  string     `json:"mode,omitempty"`
	SecretRef             *SecretRef `json:"secretRef,omitempty"`
	CABundle              string     `json:"caBundle,omitempty"`
	InsecureSkipTLSVerify bool       `json:"insecureSkipTLSVerify,omitempty"`
}

// Reader reads them with the hub's own account.
type Reader struct {
	Dynamic   dynamic.Interface
	Kube      kubernetes.Interface
	Namespace string
}

// Sources lists every Source that is not disabled.
func (r *Reader) Sources(ctx context.Context) ([]Source, error) {
	l, err := r.Dynamic.Resource(sourceGVR).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := make([]Source, 0, len(l.Items))
	for i := range l.Items {
		s := Source{Name: l.Items[i].GetName()}
		if err := decodeSpec(l.Items[i].Object, &s.Spec); err != nil {
			return nil, fmt.Errorf("source %s: %w", s.Name, err)
		}
		if !s.Spec.Disabled {
			out = append(out, s)
		}
	}
	return out, nil
}

// Source reads one.
func (r *Reader) Source(ctx context.Context, name string) (*Source, error) {
	u, err := r.Dynamic.Resource(sourceGVR).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	s := &Source{Name: name}
	if err := decodeSpec(u.Object, &s.Spec); err != nil {
		return nil, err
	}
	if s.Spec.Disabled {
		// Turned off: neither its charts nor its credentials are used.
		return nil, fmt.Errorf("the source %s is turned off", name)
	}
	return s, nil
}

// Target reads one GitTarget, with its defaults.
func (r *Reader) Target(ctx context.Context, name string) (*GitTarget, error) {
	u, err := r.Dynamic.Resource(targetGVR).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	t := &GitTarget{Name: name}
	if err := decodeSpec(u.Object, &t.Spec); err != nil {
		return nil, err
	}
	if t.Spec.Branch == "" {
		t.Spec.Branch = "main"
	}
	return t, nil
}

// Secret reads the Secret a ref names; nil without a ref.
func (r *Reader) Secret(ctx context.Context, ref *SecretRef) (map[string][]byte, error) {
	if ref == nil || ref.Name == "" {
		return nil, nil
	}
	s, err := r.Kube.CoreV1().Secrets(r.Namespace).Get(ctx, ref.Name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, apierrors.NewBadRequest(fmt.Sprintf("the Secret %s/%s does not exist: save the credentials again", r.Namespace, ref.Name))
	}
	if err != nil {
		return nil, err
	}
	if s.Type == corev1.SecretTypeServiceAccountToken || s.Type == corev1.SecretTypeTLS {
		return nil, apierrors.NewBadRequest(fmt.Sprintf("the Secret %s/%s is of type %s, not credentials", r.Namespace, ref.Name, s.Type))
	}
	return s.Data, nil
}

func decodeSpec(o map[string]any, into any) error {
	spec, _ := o["spec"].(map[string]any)
	return runtime.DefaultUnstructuredConverter.FromUnstructured(spec, into)
}
