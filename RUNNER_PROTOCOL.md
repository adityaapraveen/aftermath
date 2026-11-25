# Runner protocol v1

A workspace owner issues a revocable runner credential. The runner sends it in an HTTPS Authorization header. Claim returns one 90-second job lease or status 204. Heartbeat and result submission use the same X-Lease-Token. A cancelled or expired lease cannot commit. Three attempts lead to terminal failure. Retry an ambiguous upload with the same bytes so the receipt remains idempotent.

The wire schema is versioned in packages/contracts. Target and detector come from the claim and are checked again on ingestion. The Worker clock controls lease expiration and the runner clock timestamps evidence.
