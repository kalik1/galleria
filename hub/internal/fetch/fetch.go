// Package fetch is the HTTP client the hub reaches chart repositories and
// forges with. The addresses come from users, so it refuses the ones that
// would turn the hub into a way around the network: loopback, link-local
// (cloud metadata services) and unspecified addresses. It checks the
// address actually dialled, after DNS, so that a name cannot point there.
package fetch

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"syscall"
	"time"
)

// Options configures one client.
type Options struct {
	CABundle []byte
	Insecure bool
	Timeout  time.Duration
}

// ErrAddress is the refusal of an address.
var ErrAddress = errors.New("the hub does not connect to loopback, link-local or unspecified addresses")

// metadata are cloud metadata and host services that are not link-local.
// Private ranges stay allowed: in-cluster forges and chart repositories
// live there.
var metadata = []netip.Addr{
	netip.MustParseAddr("100.100.100.200"), // Alibaba Cloud
	netip.MustParseAddr("168.63.129.16"),   // Azure WireServer
	netip.MustParseAddr("fd00:ec2::254"),   // AWS, IPv6
}

// Allowed reports whether the hub may dial ip.
func Allowed(ip netip.Addr) bool {
	ip = ip.Unmap()
	for _, m := range metadata {
		if ip == m {
			return false
		}
	}
	return ip.IsValid() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast() &&
		!ip.IsInterfaceLocalMulticast() && !ip.IsMulticast() && !ip.IsUnspecified()
}

// AllowLoopback lets tests use httptest servers.
var AllowLoopback = false

func control(_, address string, _ syscall.RawConn) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	if AllowLoopback && ap.Addr().Unmap().IsLoopback() {
		return nil
	}
	if !Allowed(ap.Addr()) {
		return fmt.Errorf("%s: %w", ap.Addr(), ErrAddress)
	}
	return nil
}

// Dialer is the guarded dialer.
func Dialer() *net.Dialer {
	return &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second, Control: control}
}

// TLSConfig returns the TLS settings of the options.
func TLSConfig(o Options) (*tls.Config, error) {
	c := &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: o.Insecure} //nolint:gosec // an administrator's choice, per source
	if len(o.CABundle) > 0 {
		pool, err := x509.SystemCertPool()
		if err != nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(o.CABundle) {
			return nil, errors.New("caBundle holds no PEM certificate")
		}
		c.RootCAs = pool
	}
	return c, nil
}

// Transport returns a guarded transport.
func Transport(o Options) (*http.Transport, error) {
	tc, err := TLSConfig(o)
	if err != nil {
		return nil, err
	}
	return &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           Dialer().DialContext,
		TLSClientConfig:       tc,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          20,
		IdleConnTimeout:       60 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}, nil
}

// Client returns a guarded client. Credentials set on a request are not
// sent to another host on a redirect (net/http drops Authorization there).
func Client(o Options) (*http.Client, error) {
	t, err := Transport(o)
	if err != nil {
		return nil, err
	}
	if o.Timeout == 0 {
		o.Timeout = 45 * time.Second
	}
	return &http.Client{Transport: t, Timeout: o.Timeout}, nil
}

// Auth is basic authentication; empty means none.
type Auth struct{ Username, Password string }

// Get reads a URL of at most limit bytes.
func Get(ctx context.Context, c *http.Client, raw string, auth Auth, limit int64) ([]byte, http.Header, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return nil, nil, err
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return nil, nil, fmt.Errorf("%q is not an http or https address", raw)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("User-Agent", "galleria-hub")
	if auth.Username != "" || auth.Password != "" {
		req.SetBasicAuth(auth.Username, auth.Password)
	}
	res, err := c.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, nil, fmt.Errorf("%s answered %s", u.Redacted(), res.Status)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(b)) > limit {
		return nil, nil, fmt.Errorf("%s is larger than %d MiB", u.Redacted(), limit>>20)
	}
	return b, res.Header, nil
}
