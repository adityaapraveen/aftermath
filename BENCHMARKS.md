# Benchmarks

## Loopback TLS scanner

Measured on 25 November 2026 with Go 1.27.4 on Linux/amd64 and an Intel Core i5-1235U. The in-process fixture serves ECDSA TLS on loopback. A lookup fixture supplies a public-format address to exercise destination policy before the dial is mapped to the fixture. The scanner performs the real handshake, certificate collection and chain validation on every iteration.

```sh
cd engine
go test ./internal/scanner -run '^$' -bench '^BenchmarkTLSConcurrent$' -benchtime=100x -count=3 -cpu=1,4,8
```

Observed ranges across three 100-scan trials per setting:

- **1 worker** averaged 906–1,084 scans/s. Per-trial p50 latency was 0.87–1.02 ms and p95 was 1.30–1.68 ms. Allocations totalled 125–126 kB per scan. Peak sampled goroutine count was 5.
- **4 workers** averaged 2,997–3,153 scans/s. Per-trial p50 latency was 1.14–1.24 ms and p95 was 1.87–2.06 ms. Allocations totalled about 128 kB per scan. Peak sampled goroutine counts were 13–14.
- **8 workers** averaged 2,547–2,725 scans/s. Per-trial p50 latency was 2.71–3.01 ms and p95 was 4.04–4.20 ms. Allocations totalled 156–163 kB per scan. Peak sampled goroutine counts were 21–24.

The benchmark observed zero errors across 900 scans. The Go allocation metric includes fixture activity in the same process. It measures allocation volume, while sampled goroutines include client, server and benchmark goroutines. Development machines and real WAN links will produce different results. Measure runner RSS, network limits, provider latency and whole-system throughput independently for capacity planning.

## Production smoke sample

On 26 November 2026, a fresh test workspace queued a software lifecycle scan for Node.js 18 through the production Vercel origin. The native runner authenticated, obtained a lease, fetched the real lifecycle advisory, and submitted its evidence in 1.80 seconds. Creating the fixture workspace through seeing the finding in Chromium took 6.86 seconds. Cloudflare measured 2 ms CPU for runner authentication, 7 ms for the claim, and 11 ms for the result submission. All three requests succeeded. The result sample was above the nominal 10 ms Free CPU allowance, so use repeated measurements before drawing a capacity conclusion. The updated result logs include per-batch D1 statements and rows read and written.

After making report validation select the observation type directly and skipping graph reads when there are no findings to score, a hosted cron result used 7 ms CPU and 329 ms wall time. Its commit batch read 29 rows and wrote 54 across seven statements. A dependency result used 8 ms CPU and 230 ms wall time. Its commit batch read nine rows and wrote six across three statements. These low-traffic samples establish the path and its approximate cost. Sustained throughput and high-percentile CPU remain unmeasured.
