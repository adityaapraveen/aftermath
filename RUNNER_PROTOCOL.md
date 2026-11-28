# Runner protocol v1

A workspace owner issues a revocable runner credential. The runner sends it in an HTTPS Authorization header. Claim returns one 90-second job lease or status 204. Heartbeat and result submission use the same X-Lease-Token. A cancelled or expired lease cannot commit. Three attempts lead to terminal failure. Retry an ambiguous upload with the same bytes so the receipt remains idempotent.

The wire schema is versioned in packages/contracts. Target and detector come from the claim and are checked again on ingestion. The Worker clock controls lease expiration and the runner clock timestamps evidence.

A scanner failure requeues the job with exponential backoff and jitter until the third attempt. A claim response lost in transit can leave a lease until timeout. Jobs are single-asset operations in Phase 1, so completed and failed observations use terminal COMPLETED or FAILED status. The schema reserves PARTIAL for future multi-step jobs.

A runner that understands the metadata-only API timeline target sends both `api` and `api-lifecycle` in `X-Aftermath-Detectors`. The lease still uses detector `api`, with target and observation kind `api_lifecycle`. The control plane verifies that the observation matches the registered sunset date. Runners advertising only `api` continue to claim API contract jobs.
