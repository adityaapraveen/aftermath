package scanner

import (
	"context"
	"runtime"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func BenchmarkTLSConcurrent(b *testing.B) {
	now := time.Now().UTC()
	scanner, server := tlsFixture(b, now, fixtureHost, 24*time.Hour, true)
	defer server.Close()
	latencies := make([]time.Duration, b.N)
	var next, peak, failures atomic.Int64
	b.ReportAllocs()
	b.ResetTimer()
	b.RunParallel(func(parallel *testing.PB) {
		for parallel.Next() {
			index := next.Add(1) - 1
			started := time.Now()
			ctx, cancel := context.WithTimeout(b.Context(), 3*time.Second)
			_, err := scanner.Scan(ctx, fixtureHost, now)
			cancel()
			latencies[index] = time.Since(started)
			if err != nil {
				failures.Add(1)
			}
			current := int64(runtime.NumGoroutine())
			for previous := peak.Load(); current > previous; previous = peak.Load() {
				if peak.CompareAndSwap(previous, current) {
					break
				}
			}
		}
	})
	b.StopTimer()
	slices.Sort(latencies)
	percentile := func(percent int) float64 {
		return float64(latencies[(b.N-1)*percent/100]) / float64(time.Microsecond)
	}
	b.ReportMetric(float64(b.N)/b.Elapsed().Seconds(), "scans/s")
	b.ReportMetric(percentile(50), "p50-us")
	b.ReportMetric(percentile(95), "p95-us")
	b.ReportMetric(float64(peak.Load()), "sampled-goroutines")
	b.ReportMetric(float64(failures.Load())/float64(b.N)*100, "errors_pct")
}
