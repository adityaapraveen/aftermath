# Database

UTC epoch milliseconds in D1, RFC 3339 UTC on the wire. Identity uses users, sessions and one-use OAuth flows. Workspaces and members own assets and runner credentials. Scan jobs reference the target and leased runner in their workspace. Scan results hold bounded observations. Findings hold current evidence and finding history holds status transitions. Composite foreign keys enforce tenant consistency. Apply migrations in ascending order.

Claim and heartbeat use guarded updates. Ingestion first fences the attempt, then gates all later batch writes on its random commit nonce. A digest permits replay after a lost acknowledgement. Hourly maintenance deletes terminal jobs older than 30 days and expired authorization records, in batches of at most 200 per category. Lease recovery also runs during claims. Findings and their status history survive job cleanup.

Later migrations add typed scanner profiles, dependency edges, schedules, encrypted notification channels and delivery leases, GitHub installations and review jobs, risk history and finding dispositions. Existing domain and software records retain their original identities. The workspace is part of relationship and authorization checks, including references from an API asset to its verified domain and from a finding to its assigned member.
