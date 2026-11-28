package main

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

func TestSARIFOnlyIncludesMappedEvidence(t *testing.T) {
	now := time.Now()
	risk := contract.Report{Detector: "lifecycle", Outcome: "ok", ObservedAt: now,
		Target:      contract.Target{Kind: "software", Product: "nodejs", Version: "16", Location: contract.Location{Path: "Dockerfile", Line: 4}},
		Observation: contract.Release{SupportKnown: true, SupportEnded: true}}
	unmapped := risk
	unmapped.Target.Location = contract.Location{}
	var buffer bytes.Buffer
	if err := writeSARIF(&buffer, "", []contract.Report{risk, unmapped}); err != nil {
		t.Fatal(err)
	}
	var output struct {
		Version string
		Runs    []struct{ Results []sarifResult }
	}
	if err := json.Unmarshal(buffer.Bytes(), &output); err != nil {
		t.Fatal(err)
	}
	if output.Version != "2.1.0" || len(output.Runs) != 1 || len(output.Runs[0].Results) != 1 {
		t.Fatalf("unexpected SARIF results: %s", buffer.String())
	}
	location := output.Runs[0].Results[0].Locations[0].Physical
	if location.Artifact.URI != "Dockerfile" || location.Region == nil || location.Region.StartLine != 4 {
		t.Fatalf("unexpected physical location: %+v", location)
	}
}
