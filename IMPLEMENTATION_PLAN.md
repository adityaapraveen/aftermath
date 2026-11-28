# Engineering checklist

## Implemented

- **Phase 0.** Architecture, threat model, operating budget, schema and versioned contracts.
- **Phase 1.** OAuth, workspace isolation, asset registration and DNS proof, runner leases, TLS and lifecycle scanners, dashboard and deployment guide.
- **Phase 2.** Two-resolver DNS records and changes, npm and Go advisories and upstream metadata, cron discovery and policy simulation, standalone resource-group conflict checks, deterministic scores, and a filterable timeline and calendar.
- **Phase 3.** Personal GitHub App installation and repository selection, push and pull request lifecycle review, scheduled scan policies, and Telegram, Discord, and signed webhook channels with retries and digests.
- **Phase 4.** Workspace dependency graph, transitive impact and explanations, API contract observations and sunset dates, credential expiry metadata, risk history, and finding disposition and assignment.
- **Phase 5.** Interactive synthetic demo, accessibility and browser checks, scanner benchmarks, and six GoReleaser archives with a signed-draft release workflow.

## Verification and release gates

- [x] Verify real GitHub OAuth and a browser-to-API-to-runner production scan through the Vercel origin.
- [x] Verify a scheduled notification against an HMAC-validating Cloudflare receiver. The production test channel has been removed.
- [x] Verify production D1 has a backup bookmark and restore a deliberately modified synthetic row in a separate, schema-matched database.
- [x] Verify repository review using the production GitHub App on the selected private repository. Verified [a manual review](https://github.com/adityaapraveen/aftermath/runs/139860656249) and [a push-triggered review](https://github.com/adityaapraveen/aftermath/runs/139866044571).
- [x] Publish and independently verify the [signed v0.1.0 CLI prerelease](https://github.com/adityaapraveen/aftermath/releases/tag/v0.1.0). Verified the detached signature and all six checksums, then ran the Linux AMD64 binary.
- [ ] Measure sustained Worker CPU and D1 load against the free-plan budget. A small production smoke sample is recorded in [Benchmarks](BENCHMARKS.md).

## Completion work

- [x] Resolve npm package-lock and shrinkwrap v1–v3, pnpm v9 and Go dependencies with direct/transitive metadata where the manifests establish it.
- [x] Review runtime pins, exact dependency advisory matches and GitHub Actions schedule risks on pushes and PRs. Fixture tests cover added risks and redact public check output.
- [x] Verify GitHub organization ownership through an authenticated, single-use OAuth flow. A real organization deployment requires an authorized organization installation.
- [x] Add hosted resource-group overlap previews, metadata-only credential import and curated API sunset assets.
- [x] Add source-mapped SARIF, optional OTLP trace export, owner-controlled retention and configurable registration safeguards.
- [ ] Publish and independently verify the updated signed CLI release.
