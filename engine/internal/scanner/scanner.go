package scanner

import (
	"context"
	"strings"
	"time"
	"unicode/utf16"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

type Engine struct {
	TLS       TLS
	Lifecycle *Lifecycle
}

func New() Engine {
	return Engine{TLS: TLS{}, Lifecycle: NewLifecycle()}
}

func (e Engine) Scan(ctx context.Context, target contract.Target) contract.Report {
	ctx, span := otel.Tracer("aftermath/scanner").Start(ctx, "aftermath.scan")
	defer span.End()
	started := time.Now()
	report := contract.Report{Version: contract.Version, Target: target, Outcome: "ok"}
	var err error
	switch target.Kind {
	case "domain":
		report.Detector = "tls"
		report.Observation, err = e.TLS.Scan(ctx, target.Host, started.UTC())
	case "software":
		report.Detector = "lifecycle"
		report.Observation, err = e.Lifecycle.Scan(ctx, target.Product, target.Version)
	case "dns":
		report.Detector = "dns"
		report.Observation, err = scanDNS(ctx, target.Host)
	case "dependency":
		report.Detector = "dependencies"
		report.Observation, err = scanDependency(ctx, target)
	case "cron":
		report.Detector = "cron"
		report.Observation, err = scanCron(ctx, target, started.UTC())
	case "api":
		report.Detector = "api"
		report.Observation, err = scanAPI(ctx, target)
	case "api_lifecycle":
		report.Detector = "api"
		var sunset time.Time
		sunset, err = time.Parse(time.DateOnly, target.SunsetDate)
		report.Observation = contract.APILifecycle{Kind: "api_lifecycle", SunsetAt: sunset}
	case "credential":
		report.Detector = "credential"
		var expiry time.Time
		expiry, err = time.Parse(time.DateOnly, target.ExpiresOn)
		report.Observation = contract.Credential{Kind: "credential", ExpiresAt: expiry}
	default:
		report.Outcome, report.Error = "failed", "unsupported asset kind"
	}
	if err != nil {
		report.Outcome, report.Error, report.Observation = "failed", Limit(err.Error(), 512), nil
	}
	report.ObservedAt = time.Now().UTC()
	report.DurationMS = time.Since(started).Milliseconds()
	span.SetAttributes(attribute.String("aftermath.detector", report.Detector), attribute.String("aftermath.outcome", report.Outcome))
	if report.Outcome == "failed" {
		span.SetStatus(codes.Error, "scan failed")
	}
	return report
}

func Limit(value string, limit int) string {
	value = strings.ToValidUTF8(value, "�")
	size := 0
	for offset, r := range value {
		size += utf16.RuneLen(r)
		if size > limit {
			return value[:offset]
		}
	}
	return value
}
