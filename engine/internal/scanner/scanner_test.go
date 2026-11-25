package scanner

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

const fixtureHost = "edge.example.com"

func TestTLSInspection(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	for _, tc := range []struct {
		name, certHost, expected string
		expiry                   time.Duration
		trusted                  bool
	}{
		{"valid", fixtureHost, "valid", 120 * time.Hour, true},
		{"expired", fixtureHost, "expired", -time.Hour, true},
		{"mismatch", "other.example.com", "hostname_mismatch", time.Hour, true},
		{"untrusted", fixtureHost, "invalid_chain", time.Hour, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scanner, server := tlsFixture(t, now, tc.certHost, tc.expiry, tc.trusted)
			defer server.Close()
			result, err := scanner.Scan(t.Context(), fixtureHost, now)
			if err != nil {
				t.Fatal(err)
			}
			if result.Validation != tc.expected || !result.ExpiresAt.Equal(now.Add(tc.expiry)) ||
				len(result.Fingerprint) != 64 || len(result.SANs) != 1 || result.SANs[0] != tc.certHost {
				t.Fatalf("unexpected certificate evidence: %+v", result)
			}
		})
	}
}

func tlsFixture(t testing.TB, now time.Time, name string, expiry time.Duration, trusted bool) (TLS, *httptest.Server) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leaf := x509.Certificate{
		SerialNumber: big.NewInt(31), Subject: pkix.Name{CommonName: name}, DNSNames: []string{name},
		NotBefore: now.Add(-24 * time.Hour), NotAfter: now.Add(expiry),
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true, IsCA: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, &leaf, &leaf, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	if trusted {
		roots.AddCert(cert)
	}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("TLS scanner sent application data")
		w.WriteHeader(500)
	}))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}, MinVersion: tls.VersionTLS12}
	server.StartTLS()
	scanner := TLS{
		roots: roots,
		resolve: func(_ context.Context, _, host string) ([]netip.Addr, error) {
			if host != fixtureHost+"." {
				t.Errorf("resolution must be absolute, got %s", host)
			}
			return []netip.Addr{netip.MustParseAddr("1.1.1.1")}, nil
		},
		dial: func(ctx context.Context, network, address string) (net.Conn, error) {
			if address != "1.1.1.1:443" {
				t.Errorf("unexpected pinned address: %s", address)
			}
			return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
		},
	}
	return scanner, server
}

func TestTLSRefusesMixedDNSAnswers(t *testing.T) {
	scanner := TLS{
		resolve: func(context.Context, string, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("::ffff:127.0.0.1")}, nil
		},
		dial: func(context.Context, string, string) (net.Conn, error) {
			t.Fatal("restricted target was dialed")
			return nil, nil
		},
	}
	if _, err := scanner.Scan(t.Context(), fixtureHost, time.Now()); err == nil {
		t.Fatal("expected restricted destination")
	}
}

func TestTLSCancellation(t *testing.T) {
	first, second := net.Pipe()
	defer func() {
		if err := errors.Join(first.Close(), second.Close()); err != nil {
			t.Error(err)
		}
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	started := time.Now()
	_, err := handshake(ctx, func(context.Context, string, string) (net.Conn, error) { return first, nil }, fixtureHost, netip.MustParseAddr("1.1.1.1"))
	if err == nil || time.Since(started) > time.Second {
		t.Fatalf("handshake did not respect the deadline: %v", err)
	}
}

func TestLifecycleMatchCacheAndUnknownPolicy(t *testing.T) {
	var requests atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.URL.Path != "/api/v1/products/nodejs/" {
			t.Errorf("unexpected request %s", r.URL.Path)
		}
		if _, err := fmt.Fprint(w, `{"result":{"releases":[{"name":"22","isEol":true,"eolFrom":"2000-01-01"},{"name":"22.2","isEol":false,"eolFrom":"2099-01-01"}]}}`); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	client := NewLifecycle()
	client.base = server.URL
	for _, tc := range []struct {
		release, cycle string
		ended          bool
	}{{"22.1.4", "22", true}, {"22.2.1", "22.2", false}, {"22.20.1", "22", true}} {
		result, err := client.Scan(t.Context(), "nodejs", tc.release)
		if err != nil || result.Cycle != tc.cycle || result.SupportEnded != tc.ended || result.ActiveSupportKnown ||
			result.FetchedAt.IsZero() || result.Source != "https://endoflife.date/nodejs" {
			t.Fatalf("unexpected policy: %+v, %v", result, err)
		}
	}
	if requests.Load() != 1 {
		t.Fatalf("expected a cached fetch, got %d", requests.Load())
	}
	if _, err := client.Scan(t.Context(), "nodejs", "23"); err == nil {
		t.Fatal("expected unmatched cycle to fail")
	}
}

func TestLifecycleHonorsTimeout(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	defer server.Close()
	client := NewLifecycle()
	client.base = server.URL
	ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
	defer cancel()
	if _, err := client.Scan(ctx, "nodejs", "22"); err == nil {
		t.Fatal("expected fetch timeout")
	}
}

func TestDiscoverOnlyPinnedRuntimes(t *testing.T) {
	dir := t.TempDir()
	for filename, contents := range map[string]string{
		".nvmrc": "v22\n", "package.json": `{"engines":{"node":">=20"}}`,
		"go.mod": "go 1.26\ntoolchain go1.27.4\n", "Dockerfile": "FROM --platform=linux/amd64 python:3.11-slim AS base\nFROM node:${NODE_VERSION}\n",
		"pyproject.toml": `requires-python = ">=3.11"`,
	} {
		if err := os.WriteFile(filepath.Join(dir, filename), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	result, err := Discover(dir)
	if err != nil || len(result) != 3 || result[0].Version != "22" || result[1].Version != "1.27.4" || result[2].Version != "3.11" {
		t.Fatalf("unexpected pins: %+v, %v", result, err)
	}
}
