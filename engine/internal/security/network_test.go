package security

import (
	"net/netip"
	"testing"
)

func TestPublicIP(t *testing.T) {
	for _, tc := range []struct {
		ip     string
		public bool
	}{
		{"1.1.1.1", true}, {"2606:4700:4700::1111", true}, {"::ffff:1.1.1.1", true},
		{"10.0.0.2", false}, {"127.0.0.1", false}, {"169.254.169.254", false}, {"100.100.100.200", false},
		{"192.0.2.1", false}, {"224.0.0.1", false}, {"198.18.0.1", false}, {"240.0.0.1", false},
		{"::1", false}, {"::", false}, {"::ffff:127.0.0.1", false}, {"fc00::1", false}, {"fe80::1%lo", false},
		{"64:ff9b::a9fe:a9fe", false}, {"2001:db8::1", false}, {"2002:a9fe:a9fe::1", false}, {"3fff:abc::1", false},
	} {
		t.Run(tc.ip, func(t *testing.T) {
			if actual := PublicIP(netip.MustParseAddr(tc.ip)); actual != tc.public {
				t.Errorf("public IP = %v, want %v", actual, tc.public)
			}
		})
	}
}

func TestHost(t *testing.T) {
	for _, tc := range []struct{ input, expected string }{
		{" Acme.example.com. ", "acme.example.com"}, {"127.0.0.1", ""}, {"localhost", ""}, {"a.local", ""},
		{"https://example.com", ""}, {"foo.example.com:443", ""}, {"foo..example.com", ""}, {"-foo.example.com", ""},
	} {
		t.Run(tc.input, func(t *testing.T) {
			got, err := Host(tc.input)
			if got != tc.expected || (err != nil) != (tc.expected == "") {
				t.Errorf("got %q, %v; want %q", got, err, tc.expected)
			}
		})
	}
}
