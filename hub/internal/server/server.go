// Package server is the hub's aggregated API server, on k8s.io/apiserver's
// generic API server: front-proxy authentication, delegated authorization,
// discovery of hub.galleria.magesgate.com, and the calls.
package server

import (
	"crypto/tls"
	"fmt"
	"net"
	"time"

	apidiscoveryv2 "k8s.io/api/apidiscovery/v2"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/runtime/serializer"
	"k8s.io/apiserver/pkg/authorization/authorizer"
	"k8s.io/apiserver/pkg/endpoints"
	"k8s.io/apiserver/pkg/endpoints/discovery"
	genericapiserver "k8s.io/apiserver/pkg/server"
	"k8s.io/apiserver/pkg/server/dynamiccertificates"
	"k8s.io/apiserver/pkg/server/healthz"
	"k8s.io/apiserver/pkg/util/compatibility"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/rest"
)

// The API.
const (
	Name    = "galleria-hub"
	Group   = "hub.galleria.magesgate.com"
	Version = "v1alpha1"
)

var (
	// Scheme knows the types the server writes itself: discovery and Status.
	Scheme = runtime.NewScheme()
	// Codecs serializes them.
	Codecs = serializer.NewCodecFactory(Scheme)
	gv     = schema.GroupVersion{Group: Group, Version: Version}
)

func init() {
	metav1.AddToGroupVersion(Scheme, schema.GroupVersion{Version: "v1"})
	Scheme.AddUnversionedTypes(schema.GroupVersion{Group: "", Version: "v1"},
		&metav1.Status{}, &metav1.APIVersions{}, &metav1.APIGroupList{}, &metav1.APIGroup{}, &metav1.APIResourceList{})
}

// Resources is the API in discovery. What each is for:
//
//	catalogs      get     search the Sources, and what they answer
//	charts        create  read a chart (inspect, versions, render): the hub
//	                      downloads from the address in the call
//	releases      Helm, as the caller. Served, but not announced: delete.
//	              The namespace controller and the garbage collector act
//	              on every resource that announces it: deleting a namespace
//	              would uninstall its releases one by one, with the
//	              controller's rights, and wait for this hub to answer.
//	              RBAC's verb is delete all the same.
//	repositories  get     read a GitTarget's files
//	              create  commit to it
func Resources() []metav1.APIResource {
	return []metav1.APIResource{
		{Name: "catalogs", SingularName: "catalog", Kind: "Catalog", Verbs: metav1.Verbs{"get", "list"}},
		{Name: "charts", SingularName: "chart", Kind: "Chart", Verbs: metav1.Verbs{"create"}},
		{Name: "releases", SingularName: "release", Kind: "Release", Namespaced: true, Verbs: metav1.Verbs{"get", "list", "create", "update"}},
		{Name: "repositories", SingularName: "repository", Kind: "Repository", Verbs: metav1.Verbs{"get", "create"}},
	}
}

// Config configures the server.
type Config struct {
	Listener      net.Listener
	ServingCert   dynamiccertificates.CertKeyContentProvider
	FrontProxy    FrontProxy
	Authorizer    authorizer.Authorizer
	API           *API
	Informers     informers.SharedInformerFactory
	ReadyzChecks  []healthz.HealthChecker
	ShutdownDelay time.Duration
}

// New returns the server. Run it with PrepareRun().RunWithContext.
func New(cfg Config) (*genericapiserver.GenericAPIServer, error) {
	c := genericapiserver.NewConfig(Codecs)
	c.EffectiveVersion = compatibility.DefaultBuildEffectiveVersion()
	c.LoopbackClientConfig = &rest.Config{}
	c.EnableProfiling = false
	c.ShutdownDelayDuration = cfg.ShutdownDelay
	c.SecureServing = &genericapiserver.SecureServingInfo{Listener: cfg.Listener, Cert: cfg.ServingCert, MinTLSVersion: tls.VersionTLS12}
	c.Authentication.Authenticator = NewAuthenticator(cfg.FrontProxy, nil)
	c.Authentication.RequestHeaderConfig = requestHeaderConfig(cfg.FrontProxy)
	if err := c.Authentication.ApplyClientCert(cfg.FrontProxy, c.SecureServing); err != nil {
		return nil, err
	}
	c.Authorization.Authorizer = cfg.Authorizer
	c.ReadyzChecks = append(c.ReadyzChecks, healthz.NamedCheck("front-proxy-ca", FrontProxyLoaded(cfg.FrontProxy)))
	c.ReadyzChecks = append(c.ReadyzChecks, cfg.ReadyzChecks...)
	s, err := c.Complete(cfg.Informers).New(Name, genericapiserver.NewEmptyDelegate())
	if err != nil {
		return nil, err
	}
	return s, install(s, cfg.API)
}

func install(s *genericapiserver.GenericAPIServer, api *API) error {
	v := metav1.GroupVersionForDiscovery{GroupVersion: gv.String(), Version: Version}
	group := metav1.APIGroup{Name: Group, Versions: []metav1.GroupVersionForDiscovery{v}, PreferredVersion: v}
	s.DiscoveryGroupManager.AddGroup(group)
	resources, err := endpoints.ConvertGroupVersionIntoToDiscovery(withKinds(Resources()))
	if err != nil {
		return fmt.Errorf("aggregated discovery: %w", err)
	}
	s.AggregatedDiscoveryGroupManager.AddGroupVersion(Group, apidiscoveryv2.APIVersionDiscovery{
		Version: Version, Resources: resources, Freshness: apidiscoveryv2.DiscoveryFreshnessCurrent,
	})
	groupPath := "/apis/" + Group
	versionPath := groupPath + "/" + Version
	mux := s.Handler.NonGoRestfulMux
	groupHandler := discovery.NewAPIGroupHandler(Codecs, group)
	mux.Handle(groupPath, groupHandler)
	mux.Handle(groupPath+"/", groupHandler)
	mux.Handle(versionPath, discovery.NewAPIVersionHandler(Codecs, gv, discovery.APIResourceListerFunc(Resources)))
	mux.HandlePrefix(versionPath+"/", api)
	return nil
}

func withKinds(in []metav1.APIResource) []metav1.APIResource {
	for i := range in {
		in[i].Group, in[i].Version = Group, Version
	}
	return in
}
