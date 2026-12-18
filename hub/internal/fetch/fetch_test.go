package fetch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestAllowed(t *testing.T) {
	for ip, want := range map[string]bool{
		"127.0.0.1": false, "::1": false, "169.254.169.254": false, "fe80::1": false, "0.0.0.0": false, "::": false,
		"::ffff:127.0.0.1": false, "::ffff:169.254.169.254": false, "224.0.0.1": false,
		"10.0.0.5": true, "192.168.6.1": true, "140.82.121.4": true, "2606:4700::1": true,
	} {
		if got := Allowed(netip.MustParseAddr(ip)); got != want {
			t.Errorf("Allowed(%s) = %v", ip, got)
		}
	}
}

func TestGetRefusesLoopback(t *testing.T) {
	AllowLoopback = false
	s := httptest.NewServer(http.NotFoundHandler())
	defer s.Close()
	c, _ := Client(Options{})
	if _, _, err := Get(context.Background(), c, s.URL, Auth{}, 10); !errors.Is(err, ErrAddress) {
		t.Errorf("err = %v", err)
	}
	if _, _, err := Get(context.Background(), c, "file:///etc/passwd", Auth{}, 10); err == nil {
		t.Error("file:// was accepted")
	}
}

func TestGetLimit(t *testing.T) {
	AllowLoopback = true
	defer func() { AllowLoopback = false }()
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(make([]byte, 11)) }))
	defer s.Close()
	c, _ := Client(Options{})
	if _, _, err := Get(context.Background(), c, s.URL, Auth{}, 10); err == nil {
		t.Error("11 bytes passed a limit of 10")
	}
	if b, _, err := Get(context.Background(), c, s.URL, Auth{}, 11); err != nil || len(b) != 11 {
		t.Error(err)
	}
}
