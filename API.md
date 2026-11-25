# API v1

The versioned API lives under `/api/v1`. Read the [OpenAPI description](docs/api/openapi.v1.json) or request `GET /api/v1/openapi.json`. Authenticated workspace endpoints take the workspace ID in the path. Browser writes require the configured origin. Runners use Bearer credentials and per-attempt lease headers.

Responses include an `X-Request-Id`. Errors have an `error` object containing `code`, `message` and `requestId`. A scan creation requires a UUID `Idempotency-Key`. Reuse it after an ambiguous response. Findings and scans return an opaque `nextCursor` where more rows are available. The timeline accepts UTC epoch milliseconds and returns upcoming dated findings ordered by deadline.

The API exposes scan schedules, dependency edges, finding dispositions, notification channels and GitHub App settings within each workspace. `GET /api/v1/runner/session` verifies runner credentials. Claim requests may advertise supported detectors in `X-Aftermath-Detectors`. Requests without the header get TLS and lifecycle claims only, so existing runners can keep operating during a rolling upgrade.

Health checks are `GET /api/v1/health` and `GET /api/v1/ready`. Readiness also checks the migrated D1 schema. Structured Worker and runner logs correlate job IDs to request IDs without emitting lease tokens or session cookies.
