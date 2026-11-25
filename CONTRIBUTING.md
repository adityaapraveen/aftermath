# Contributing

Start with the smallest observable change. A detector change should show how its evidence moves from the CLI to the dashboard. A job protocol change should explain the invariant it protects and test cancellation, failure or replay where applicable.

Run `npm ci`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm run contracts -- --check` and `npm test` from the root. Run `npx playwright install chromium` and `npm run test:browser` for the UI flow. The browser fixture creates an isolated local D1 database and authenticates through a test session. The API suite separately exercises GitHub OAuth with mocked provider responses.

Run `go test -race ./...` and `golangci-lint run` from `engine`. When editing the wire contract, update the Zod schema, run `npm run contracts`, and validate the Go reports against the generated schemas. The same schemas are embedded in the OpenAPI document.

Use the normal integration path first. For a stuck job, inspect its state and attempt count, then compare the runner log with the Worker request ID and job ID. Claim or heartbeat authorization errors usually indicate an expired or revoked runner token. A conflict on an authenticated heartbeat indicates a lost lease.

Frontend work follows the checked-in Anthropic frontend-design skill under `.agents/skills/frontend-design`. The source revision and content hash are in `skills-lock.json`.

The overview adapts the [Gridline dashboard card](https://ui.watermelon.sh/dashboard/gridline-dashboard). The timeline and clipboard interactions adapt [Continuous Tabs](https://ui.watermelon.sh/animated-components/continuous-tabs) and [Copy Confirm](https://ui.watermelon.sh/animated-components/copy-confirm). They were installed from the free Watermelon shadcn registry and are maintained locally under `apps/web/src/watermelon`. Preserve the included MIT notice and reuse the existing tokens when replacing a component.
