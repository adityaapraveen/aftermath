package scanner

import (
	"context"
	"strings"
	"time"
	"unicode/utf16"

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
	default:
		report.Outcome, report.Error = "failed", "unsupported asset kind"
	}
	if err != nil {
		report.Outcome, report.Error, report.Observation = "failed", Limit(err.Error(), 512), nil
	}
	report.ObservedAt = time.Now().UTC()
	report.DurationMS = time.Since(started).Milliseconds()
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
