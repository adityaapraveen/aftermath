# Aftermath architecture

Aftermath turns verifiable infrastructure deadlines into evidence-backed findings.

```mermaid
flowchart LR
  Browser[React dashboard] -->|same origin session| Worker[Hono Worker]
  Worker --> D1[(D1 jobs and findings)]
  Worker -->|DNS TXT proof| DNS[Public DoH resolver]
  Runner[Native Go runner] -->|scoped HTTPS claim and upload| Worker
  Runner -->|TLS handshake| Target[Verified hostname]
  Runner -->|read release policy| Lifecycle[endoflife.date]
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

The Worker owns identity, jobs and persistence. The Go module owns network access and deterministic evidence. D1 is the durable job store. A job is the unit of quota and retry. Each invocation targets one asset so a failure can be retried independently.

At roughly 100 active workspaces, measure indexed rows, request CPU, runner idle polls and queue age. At 1,000, evaluate asynchronous dispatch and notifications, reduce idle polling and partition runner pools. At 10,000, assess workspace-sharded persistence and regional pools after measuring primary contention and retention load. These are review points. The actual load depends on scan frequency, runner count and evidence size.
