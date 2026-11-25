package scanner

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
	"github.com/adityaapraveen/aftermath/engine/internal/security"
)

type TLS struct {
	resolve func(context.Context, string, string) ([]netip.Addr, error)
	dial    func(context.Context, string, string) (net.Conn, error)
	roots   *x509.CertPool
}

func (s TLS) Scan(ctx context.Context, hostname string, now time.Time) (contract.Certificate, error) {
	var result contract.Certificate
	host, err := security.Host(hostname)
	if err != nil {
		return result, err
	}
	resolve := s.resolve
	if resolve == nil {
		resolve = net.DefaultResolver.LookupNetIP
	}
	addresses, err := resolve(ctx, "ip", host+".")
	if err != nil || len(addresses) == 0 {
		return result, errors.New("hostname did not resolve")
	}
	for _, addr := range addresses {
		if !security.PublicIP(addr) {
			return result, errors.New("hostname resolves to a restricted network address")
		}
	}

	dial := s.dial
	if dial == nil {
		dial = (&net.Dialer{Timeout: 3 * time.Second}).DialContext
	}
	var state tls.ConnectionState
	var connected bool
	for _, addr := range addresses[:min(len(addresses), 4)] {
		state, err = handshake(ctx, dial, host, addr.Unmap())
		if err == nil {
			connected = true
			break
		}
	}
	if !connected || len(state.PeerCertificates) == 0 {
		return result, errors.New("TLS handshake failed or peer did not present a certificate")
	}
	leaf := state.PeerCertificates[0]
	certFingerprint := sha256.Sum256(leaf.Raw)
	sans := make([]string, 0, 32)
	for _, name := range leaf.DNSNames[:min(len(leaf.DNSNames), 32)] {
		sans = append(sans, Limit(name, 253))
	}
	for _, addr := range leaf.IPAddresses[:min(len(leaf.IPAddresses), 32-len(sans))] {
		sans = append(sans, addr.String())
	}
	result = contract.Certificate{
		Kind: "certificate", Issuer: Limit(leaf.Issuer.String(), 1024), Subject: Limit(leaf.Subject.String(), 1024), SANs: sans,
		Serial: Limit(leaf.SerialNumber.Text(16), 128), Fingerprint: hex.EncodeToString(certFingerprint[:]),
		IssuedAt: leaf.NotBefore.UTC(), ExpiresAt: leaf.NotAfter.UTC(),
		Validation: validation(leaf, state.PeerCertificates[1:], s.roots, host, now),
	}
	return result, nil
}

func handshake(ctx context.Context, dial func(context.Context, string, string) (net.Conn, error), host string, addr netip.Addr) (_ tls.ConnectionState, err error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	raw, err := dial(ctx, "tcp", net.JoinHostPort(addr.String(), "443"))
	if err != nil {
		return tls.ConnectionState{}, err
	}
	defer func() { err = errors.Join(err, raw.Close()) }()
	// Inspection must see invalid certificates. No application data is sent,
	// and Scan verifies the leaf and chain separately before reporting trust.
	client := tls.Client(raw, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12, InsecureSkipVerify: true}) //nolint:gosec
	if err := client.HandshakeContext(ctx); err != nil {
		return tls.ConnectionState{}, fmt.Errorf("handshake: %w", err)
	}
	return client.ConnectionState(), nil
}

func validation(leaf *x509.Certificate, chain []*x509.Certificate, roots *x509.CertPool, host string, now time.Time) string {
	if now.Before(leaf.NotBefore) {
		return "not_yet_valid"
	}
	if !now.Before(leaf.NotAfter) {
		return "expired"
	}
	if leaf.VerifyHostname(host) != nil {
		return "hostname_mismatch"
	}
	intermediates := x509.NewCertPool()
	for _, cert := range chain {
		intermediates.AddCert(cert)
	}
	if _, err := leaf.Verify(x509.VerifyOptions{
		DNSName: host, CurrentTime: now, Roots: roots, Intermediates: intermediates,
	}); err != nil {
		return "invalid_chain"
	}
	return "valid"
}
