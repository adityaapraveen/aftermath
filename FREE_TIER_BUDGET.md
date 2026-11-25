# Free-tier budget

Provider documentation reviewed on 25 November 2026.

- Workers Free allows 100,000 Worker requests/day and 10 ms CPU per invocation including Cron. Static assets can be served without invoking the API. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- D1 Free includes 5 million rows read/day, 100,000 written/day, 5 GB total, a 500 MB limit per database and 50 queries per invocation. Index writes count. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- Queues Free includes 10,000 operations/day with 24-hour message retention. Phase 1 uses D1 leases and consumes zero Queue operations. [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/)
- Standard hosted Actions runners in public repositories and Actions on self-hosted runners are free from GitHub. GitHub Free's current private hosted allowance is $12 in monthly included compute, shared with eligible cloud-sandbox usage. Owned runner hardware can have operating costs. [Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage) and [Included product usage](https://docs.github.com/en/billing/reference/product-usage-included)

Phase 1 configures 20 scan creations per UTC day and workspace, 30 open jobs, two unexpired leases, 50 assets, and 32 KiB per result. Idle runner polling can dominate the request budget. One idle runner per workspace across 100 workspaces at a 30-second interval uses 288,000 requests/day. Use scheduled, bounded runner sessions and check account-wide usage before raising limits.

The Worker rate-limit binding applies approximate per-location request budgets. D1 enforces job and storage-facing workspace caps exactly. The application does not change the underlying Cloudflare or GitHub billing plan.
