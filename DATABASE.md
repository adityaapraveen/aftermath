# Database

UTC epoch milliseconds in D1, RFC 3339 UTC on the wire. Identity uses users, sessions and one-use OAuth flows. Workspaces and members own assets and runner credentials. Scan jobs reference the target and leased runner in their workspace. Scan results hold bounded observations. Findings hold current evidence and finding history holds status transitions. Composite foreign keys enforce tenant consistency. Apply migrations in ascending order.

Claim and heartbeat use guarded updates. Ingestion first fences the attempt, then gates all later batch writes on its random commit nonce. A digest permits replay after a lost acknowledgement. Terminal job results have 30-day retention. Findings and their status history survive job cleanup.
