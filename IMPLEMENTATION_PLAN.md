# Engineering checklist

## Phase 0

- [x] Inspect workspace and review current provider documentation and operating limits.
- [x] Review existing products and define the intended differentiation.
- [x] Record architecture, threats, schema, contracts and engineering decisions before runtime code.
- [x] Record dependencies. Public DNS, trust roots, a reachable lifecycle source and OAuth credentials are required on their respective paths.

## Phase 1

- [x] D1 migration, GitHub OAuth sessions and workspace membership.
- [x] Register software and verify domain ownership.
- [x] Enqueue, claim, retry, cancel and commit an authorized scan.
- [x] Run the TLS and lifecycle detectors from the CLI and runner.
- [x] Display evidence, upcoming deadlines and scan status.
- [x] Exercise fixtures across CLI, API, D1 and browser.
- [x] Document local and hosted setup.

Verified the GitHub OAuth and DNS proof flows with provider fixtures. Verified a public TLS handshake and a live endoflife.date result through the native runner, local Worker, D1 and browser. A real OAuth app callback and hosted Cloudflare deployment require operator setup. Phase 1 uses fixed severity bands and exposes individual scanner observations.

## Subsequent phases

- [ ] Phase 2. Add DNS, dependency and cron scanners, numeric risk scoring and expanded timeline filters.
- [ ] Phase 3. Add GitHub App installations, repository scanning, checks, scheduled scans and notifications.
- [ ] Phase 4. Add dependency edges and traversal, API contract drift, credential metadata and risk history.
- [ ] Phase 5. Run security, performance, accessibility and recovery reviews. Publish signed binaries and a synthetic public demo.
