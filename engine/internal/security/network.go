package security

import (
	"errors"
	"net"
	"net/netip"
	"regexp"
	"strings"
)

var hostPattern = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`)

func Host(raw string) (string, error) {
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(raw), "."))
	if len(host) > 253 || !hostPattern.MatchString(host) || net.ParseIP(host) != nil {
		return "", errors.New("expected a fully qualified DNS hostname")
	}
	for _, suffix := range []string{".localhost", ".local", ".internal", ".invalid", ".onion", ".test", ".home.arpa"} {
		if strings.HasSuffix(host, suffix) {
			return "", errors.New("expected a public DNS hostname")
		}
	}
	return host, nil
}

var publicIPv6 = netip.MustParsePrefix("2000::/3")

var reserved = func() []netip.Prefix {
	ranges := []string{
		"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
		"172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
		"198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
		"2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
	}
	prefixes := make([]netip.Prefix, 0, len(ranges))
	for _, network := range ranges {
		prefixes = append(prefixes, netip.MustParsePrefix(network))
	}
	return prefixes
}()

func PublicIP(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsGlobalUnicast() || addr.Zone() != "" || addr.Is6() && !publicIPv6.Contains(addr) {
		return false
	}
	for _, prefix := range reserved {
		if prefix.Contains(addr) {
			return false
		}
	}
	return true
}
