// Command galleria-hub is Galleria's backend: an aggregated API
// (hub.galleria.magesgate.com) that reads Helm charts, runs Helm as the
// caller and writes to Git repositories.
package main

import (
	"context"
	"flag"
	"fmt"
	"net"
	"os"
	"strconv"
	"time"

	genericapiserver "k8s.io/apiserver/pkg/server"
	"k8s.io/apiserver/pkg/server/healthz"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/informers"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/klog/v2"

	"github.com/kalik1/galleria/hub/internal/certs"
	"github.com/kalik1/galleria/hub/internal/charts"
	"github.com/kalik1/galleria/hub/internal/gitops"
	"github.com/kalik1/galleria/hub/internal/releases"
	"github.com/kalik1/galleria/hub/internal/server"
	"github.com/kalik1/galleria/hub/internal/sources"
)

// version is set at build time: -ldflags "-X main.version=0.1.0".
var version = "dev"

const service = "galleria-hub"

func main() {
	klog.InitFlags(nil)
	var (
		kubeconfig = flag.String("kubeconfig", "", "kubeconfig file; empty means the pod's ServiceAccount")
		bind       = flag.String("bind-address", "", "address to listen on; empty means all")
		port       = flag.Int("secure-port", 8443, "HTTPS port")
		namespace  = flag.String("namespace", envOr("POD_NAMESPACE", "galleria"), "the hub's namespace: its certificates and the credentials of sources and Git targets")
		show       = flag.Bool("version", false, "print the version and exit")
	)
	flag.Parse()
	if *show {
		fmt.Println(version)
		return
	}
	cfg, err := clientcmd.BuildConfigFromFlags("", *kubeconfig)
	if err == nil {
		cfg = rest.AddUserAgent(cfg, "galleria-hub/"+version)
		cfg.QPS, cfg.Burst = 50, 100
		err = run(genericapiserver.SetupSignalContext(), cfg, *bind, *port, *namespace)
	}
	if err != nil {
		klog.ErrorS(err, "The hub stopped")
		klog.FlushAndExit(klog.ExitFlushTimeout, 1)
	}
	klog.Flush()
}

func run(ctx context.Context, cfg *rest.Config, bind string, port int, namespace string) error {
	kube, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return err
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return err
	}
	disc, err := discovery.NewDiscoveryClientForConfig(cfg)
	if err != nil {
		return err
	}
	// One replica (a Recreate Deployment): it always holds the duties a
	// leader would.
	cm := certs.NewManager(certs.Config{
		Client: kube, Namespace: namespace, SecretName: "galleria-hub-tls",
		DNSNames:   []string{service + "." + namespace + ".svc", service + "." + namespace + ".svc.cluster.local", service},
		APIService: certs.NewAPIServicePatcher(dyn, server.Version+"."+server.Group),
		IsLeader:   func() bool { return true },
	})
	go cm.Run(ctx)
	if err := cm.WaitLoaded(ctx); err != nil {
		return err
	}
	fp, err := server.NewFrontProxy(kube)
	if err != nil {
		return err
	}
	if err := fp.RunOnce(ctx); err != nil {
		klog.ErrorS(err, "Reading the API server's front-proxy settings")
	}
	authz, err := server.NewAuthorizer(kube.AuthorizationV1())
	if err != nil {
		return err
	}
	l, err := net.Listen("tcp", net.JoinHostPort(bind, strconv.Itoa(port)))
	if err != nil {
		return err
	}
	reader := &sources.Reader{Dynamic: dyn, Kube: kube, Namespace: namespace}
	srv, err := server.New(server.Config{
		Listener: l, ServingCert: cm, FrontProxy: fp, Authorizer: authz,
		Informers:     informers.NewSharedInformerFactory(kube, 0),
		ReadyzChecks:  []healthz.HealthChecker{healthz.NamedCheck("serving-certificate", cm.Loaded)},
		ShutdownDelay: 3 * time.Second,
		API: &server.API{
			Version: version, Reader: reader, Charts: &charts.Client{Reader: reader},
			Releases: &releases.Engine{Config: cfg}, Git: &gitops.Service{Reader: reader}, Discovery: disc,
		},
	})
	if err != nil {
		_ = l.Close()
		return err
	}
	klog.InfoS("Serving the hub", "address", l.Addr().String(), "version", version)
	return srv.PrepareRun().RunWithContext(ctx)
}

func envOr(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}
