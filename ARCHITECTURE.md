# Aftermath architecture

Aftermath turns verifiable infrastructure deadlines into evidence-backed findings.

```mermaid
flowchart LR
  Browser[React dashboard] -->|same origin session| Vercel[Vercel static site and API rewrite]
  Vercel --> Worker[Hono Worker]
  Worker --> D1[(D1 jobs and findings)]
  Worker -->|DNS TXT proof| DNS[Public DoH resolver]
  Runner[Native Go runner] -->|scoped HTTPS claim and upload| Worker
  Runner -->|TLS handshake| Target[Verified hostname]
  Runner -->|read release policy| Lifecycle[endoflife.date]
  Runner -->|resolved-version evidence| Dependency[OSV and npm registry]
  Worker -->|repository events and check results| Github[GitHub App]
  Worker -->|encrypted channel configuration| Alerts[Telegram, Discord and webhooks]
  CLI[Standalone Go CLI] -->|same scanners| Target
  CLI --> Lifecycle
```

```mermaid
sequenceDiagram
  participant U as Workspace member
  participant A as Worker
  participant D as D1
  participant R as Go runner
  U->>A: Register asset and verify DNS proof if required
  U->>A: Enqueue scan with idempotency key
  A->>D: Insert only within workspace budgets
  R->>A: Claim with workspace runner credential
  A->>D: Lease one eligible job atomically
  R->>R: Collect evidence under a timeout
  R->>A: Submit with job ID and lease token
  A->>D: Commit result, findings and terminal state in one batch
  U->>A: Read findings and timeline
```

The Worker owns identity, jobs, risk scoring and persistence. The Go module handles public network probes and deterministic evidence collection. D1 is the durable job store. A job is the unit of quota and retry. Each invocation targets one asset so a failure can be retried independently. The standalone Worker also serves the React app for local development and Cloudflare-only hosting.

Workspace policies enqueue due scans in guarded, idempotent batches. The outbox records alert transitions during findings ingestion. Separate scheduled handlers claim and retry notification deliveries and GitHub lifecycle reviews. External delivery is at least once. Signed outgoing webhooks carry an event identifier for receiver-side deduplication.

At roughly 100 active workspaces, measure indexed rows, request CPU, runner idle polls and queue age. At 1,000, evaluate asynchronous dispatch and notifications, reduce idle polling and partition runner pools. At 10,000, assess workspace-sharded persistence and regional pools after measuring primary contention and retention load. These are review points. The actual load depends on scan frequency, runner count and evidence size.
