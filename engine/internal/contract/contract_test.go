package contract

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

func TestWireSchema(t *testing.T) {
	now := time.Date(2026, 11, 25, 0, 0, 0, 123456789, time.UTC)
	domain := Target{Kind: "domain", Host: "edge.example.com"}
	software := Target{Kind: "software", Product: "nodejs", Version: "22"}
	for _, tc := range []struct {
		name, schema string
		value        any
	}{
		{"domain claim", "claim", Claim{Version: 1, ID: "00000000-0000-4000-8000-000000000001", LeaseToken: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", LeaseSeconds: 90, Target: domain}},
		{"TLS report", "report", Report{Version: 1, Detector: "tls", Target: domain, ObservedAt: now, DurationMS: 30, Outcome: "ok",
			Observation: Certificate{Kind: "certificate", Issuer: "Example", Subject: "Example", SANs: []string{}, Serial: "1", Fingerprint: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", IssuedAt: now, ExpiresAt: now.Add(time.Hour), Validation: "valid"}}},
		{"software report", "report", Report{Version: 1, Detector: "lifecycle", Target: software, ObservedAt: now, DurationMS: 30, Outcome: "ok",
			Observation: Release{Kind: "release", Cycle: "22", SupportKnown: true, SupportEndsAt: &now, Source: "https://endoflife.date/nodejs", FetchedAt: now}}},
		{"failed report", "report", Report{Version: 1, Detector: "tls", Target: domain, ObservedAt: now, DurationMS: 12, Outcome: "failed", Error: "lookup failed"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := os.ReadFile("../../../packages/contracts/" + tc.schema + ".v1.schema.json")
			if err != nil {
				t.Fatal(err)
			}
			document, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
			if err != nil {
				t.Fatal(err)
			}
			compiler := jsonschema.NewCompiler()
			compiler.AssertFormat()
			if err := compiler.AddResource("contract.json", document); err != nil {
				t.Fatal(err)
			}
			schema, err := compiler.Compile("contract.json")
			if err != nil {
				t.Fatal(err)
			}
			wire, err := json.Marshal(tc.value)
			if err != nil {
				t.Fatal(err)
			}
			value, err := jsonschema.UnmarshalJSON(bytes.NewReader(wire))
			if err != nil {
				t.Fatal(err)
			}
			if err := schema.Validate(value); err != nil {
				t.Fatalf("wire output violates shared schema: %v\n%s", err, wire)
			}
		})
	}
}
