package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

type sarifMessage struct {
	Text string `json:"text"`
}

type sarifRegion struct {
	StartLine int `json:"startLine"`
}

type sarifArtifact struct {
	URI string `json:"uri"`
}

type sarifPhysicalLocation struct {
	Artifact sarifArtifact `json:"artifactLocation"`
	Region   *sarifRegion  `json:"region,omitempty"`
}

type sarifLocation struct {
	Physical sarifPhysicalLocation `json:"physicalLocation"`
}

type sarifResult struct {
	RuleID    string          `json:"ruleId"`
	Level     string          `json:"level"`
	Message   sarifMessage    `json:"message"`
	Locations []sarifLocation `json:"locations"`
}

func writeSARIF(output io.Writer, scanPath string, reports []contract.Report) error {
	prefix := ""
	if scanPath != "" {
		if info, err := os.Stat(scanPath); err == nil && !info.IsDir() {
			scanPath = filepath.Dir(scanPath)
		}
		if cwd, err := os.Getwd(); err == nil {
			if root, err := filepath.Abs(scanPath); err == nil {
				relative, err := filepath.Rel(cwd, root)
				if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
					prefix = relative
				}
			}
		}
	}
	results := []sarifResult{}
	for _, report := range reports {
		location := report.Target.Location
		if report.Outcome != "ok" || location.Path == "" {
			continue
		}
		severity := reportSeverity(report)
		if severity == 0 {
			continue
		}
		level := [...]string{"", "note", "warning", "error", "error"}[severity]
		uri := (&url.URL{Path: filepath.ToSlash(filepath.Join(prefix, location.Path))}).EscapedPath()
		physical := sarifPhysicalLocation{Artifact: sarifArtifact{URI: uri}}
		if location.Line > 0 {
			physical.Region = &sarifRegion{StartLine: location.Line}
		}
		results = append(results, sarifResult{RuleID: "aftermath/" + report.Detector, Level: level,
			Message: sarifMessage{Text: sarifSummary(report)}, Locations: []sarifLocation{{Physical: physical}}})
	}
	return json.NewEncoder(output).Encode(map[string]any{
		"$schema": "https://json.schemastore.org/sarif-2.1.0.json",
		"version": "2.1.0",
		"runs": []any{map[string]any{
			"tool":    map[string]any{"driver": map[string]string{"name": "Aftermath", "version": version}},
			"results": results,
		}},
	})
}

func sarifSummary(report contract.Report) string {
	label := targetLabel(report.Target)
	switch evidence := report.Observation.(type) {
	case contract.Dependency:
		if len(evidence.Advisories) != 0 {
			return label + " matches published advisories " + strings.Join(evidence.Advisories, ", ") + ". Review the reported fixes before upgrading."
		}
		return label + " is deprecated or has an archived upstream repository. Review the upstream migration guidance."
	case contract.Cron:
		return label + " has a simulated timezone or scheduling-policy risk. Review the scan's execution evidence."
	case contract.Release:
		if evidence.SupportEnded {
			return label + " is outside upstream support. Check " + evidence.Source + " for supported versions."
		}
		return label + " is approaching an upstream support deadline. Check " + evidence.Source + " for migration guidance."
	default:
		return fmt.Sprintf("%s has an observed %s risk. Review the scan evidence.", label, report.Detector)
	}
}
