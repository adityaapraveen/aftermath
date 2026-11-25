# Engineering checklist

## Implemented

- **Phase 0.** Architecture, threat model, operating budget, schema and versioned contracts.
- **Phase 1.** OAuth, workspace isolation, asset registration and DNS proof, runner leases, TLS and lifecycle scanners, dashboard and deployment guide.
- **Phase 2.** Two-resolver DNS records and changes, exact-version npm and Go advisory checks, cron discovery and simulation, deterministic scores, and filterable timeline and calendar.
- **Phase 3.** Personal GitHub App installation and repository selection, push and pull request lifecycle review, scheduled scan policies, and Telegram, Discord, and signed webhook channels with retries and digests.
- **Phase 4.** Workspace dependency graph, transitive impact and explanations, API contract observations and sunset dates, credential expiry metadata, risk history, and finding disposition and assignment.
- **Phase 5.** Interactive synthetic demo, accessibility and browser checks, scanner benchmarks, and six GoReleaser archives with a signed-draft release workflow.

## Verification and release gates

- [ ] Run real GitHub OAuth, a personal GitHub App installation and an outbound channel with production configuration.
- [ ] Deploy the Worker and D1 and verify the complete Vercel flow at the public origin.
- [ ] Create and verify the first signed draft release. The Sigstore transparency log can expose the repository and workflow identity.
- [ ] Rehearse production backup and recovery and measure Worker CPU, database rows and end-to-end latency against the free-plan budget.

## Remaining specification coverage

- Extend dependency evidence beyond OSV and npm deprecation, including deps.dev, upstream maintenance data and upgrade recommendations. Add additional lockfile ecosystems when there are representative fixtures.
- Extend GitHub App discovery beyond runtime lifecycle files and personal-account installations. Support dependency and cron reviews and organization installations with a verified admin authorization flow.
- Extend cron policy checks to cross-job resource groups and declared completion deadlines, and add credential import and a curated API lifecycle registry.
- Add source-mapped SARIF, OpenTelemetry export, self-service retention settings and stronger abuse controls if required for public registration.
