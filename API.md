# API v1

The versioned API lives under `/api/v1`. Read the [OpenAPI description](docs/api/openapi.v1.json) or request `GET /api/v1/openapi.json`. Authenticated workspace endpoints take the workspace ID in the path. Browser writes require the configured origin. Runners use Bearer credentials and per-attempt lease headers.

Responses include an `X-Request-Id`. Errors have an `error` object containing `code`, `message` and `requestId`. A scan creation requires a UUID `Idempotency-Key`. Reuse it after an ambiguous response. Findings and scans return an opaque `nextCursor` where more rows are available. The timeline accepts UTC epoch milliseconds and returns upcoming dated findings ordered by deadline.

The API exposes scan schedules, dependency edges, finding dispositions, notification channels and GitHub App settings within each workspace. `GET /api/v1/runner/session` verifies runner credentials. Claim requests may advertise supported detectors in `X-Aftermath-Detectors`. Requests without the header get TLS and lifecycle claims only, so existing runners can keep operating during a rolling upgrade.

Health checks are `GET /api/v1/health` and `GET /api/v1/ready`. Readiness also checks the migrated D1 schema. Structured Worker and runner logs correlate job IDs to request IDs without emitting lease tokens or session cookies.

## Workspace policies and imports

- `GET /api/v1/workspaces/:id/retention` returns `{days}`. An owner can `PATCH` it with `7`, `14` or `30`. Cleanup applies to terminal scan observations, repository reviews and notification delivery history. Findings keep their audit records.
- `POST /api/v1/workspaces/:id/assets/credential-import` accepts `{"credentials":[{"name":"Signing certificate","label":"Release signer","expiresOn":"2027-06-30"}]}` from a workspace owner. Import upserts by label, supports 1–20 records, and rejects the entire batch when a deadline conflicts with an active job or the workspace is full. Exporters should supply metadata only.
- `GET /api/v1/workspaces/:id/api-lifecycle-registry` returns maintained entries with an upstream URL, version, sunset date and verification date. Register an asset of kind `api_lifecycle` with a `registryId`, or supply `provider`, `version`, `sunsetDate`, `verifiedOn` and `source`. The runner records the published date without contacting the provider. API contract probes still use verified hostnames.
- Cron asset creation and updates accept an optional `resourceGroup`. `GET /api/v1/workspaces/:id/schedule-groups` returns member-scoped grouped schedules with expected durations for browser simulation.
- `POST /api/v1/auth/github/organization` accepts `workspace` and `installationId` from a signed-in owner and returns the GitHub authorization URL. The one-use callback verifies the selected installation, workspace owner and active organization admin identity.
