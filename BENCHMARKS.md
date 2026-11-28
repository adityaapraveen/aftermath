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

## Three-minute production workload

On 28 November 2026, a disposable workspace sent one authenticated dashboard or timeline request per second through the production Vercel origin. Every 15 seconds it queued a job, claimed it through the normal runner API, invoked the native CLI, and submitted its report. The 12 scans alternated across cron simulation, credential rotation metadata and API sunset metadata. The fixture used synthetic identifiers and was removed after testing.

```sh
AFTERMATH_BENCHMARK_PRODUCTION=yes node scripts/production-benchmark.mjs \
  /path/to/production-wrangler.json /path/to/aftermath
```

The script uses the operator's linked Wrangler account and records Cloudflare CPU traces for tagged requests. It also sums the D1 metadata reported by each result's commit batch. Cloudflare D1 GraphQL analytics supply separately scoped database totals for the observation window, including ambient database work. The benchmark represents modest interactive traffic and bounded jobs on an otherwise quiet deployment. Apply the daily workspace and account quotas independently of these measurements. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 billing metrics](https://developers.cloudflare.com/d1/platform/pricing/)

The initial run completed 216 requests with no HTTP failures and no non-success Worker outcomes. Worker CPU was 2 ms at p50 and 5 ms at p95 across all requests. Result-submission CPU was 4 ms at p50 and 13 ms at p95 across 12 submissions. Two invocations exceeded the nominal 10 ms CPU budget and both completed. The 12 result batches read 224 rows and wrote 198. D1 Analytics reported 3,098 rows read and 194 rows written for the aggregate window.

The repeat run used the same workload after moving the downstream reach count into a workspace-scoped D1 query and serializing result evidence once. All 216 requests and all 12 scans again completed. Across the repeat run:

- Worker CPU remained 2 ms at p50 and 5 ms at p95. The largest recorded invocation used 11 ms.
- Result-submission CPU was 4 ms at p50 and 11 ms at p95. Two of the 12 submissions reached 11 ms. With 12 samples, nearest-rank p95 is the largest observation.
- End-to-end p95 through Vercel was 385 ms for dashboard summaries, 370 ms for timeline reads and 367 ms for result submissions.
- The 12 result batches read 224 rows and wrote 198. D1 Analytics reported 8,150 rows read and 338 rows written for the aggregate window, which also covered ordinary OAuth and scheduled work.
- The short sample used less than 0.4% of either daily D1 row allowance. Continuous traffic at the experiment's request rate would exceed the Worker daily request limit, and the workspace's 20-scan daily cap independently bounds ingestion.

These two runs establish actual operation at the measured load with occasional CPU overruns. They leave peak concurrency and cold-start performance outside the measured workload.
