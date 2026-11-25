# Free-tier budget

Provider documentation reviewed on 25 November 2026.

- Workers Free allows 100,000 Worker requests/day and 10 ms CPU per invocation including Cron. Static assets can be served without invoking the API. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- D1 Free includes 5 million rows read/day, 100,000 written/day, 5 GB total, a 500 MB limit per database and 50 queries per invocation. Index writes count. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- Queues Free includes 10,000 operations/day with 24-hour message retention. Aftermath uses D1 leases and consumes zero Queue operations. [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/)
- Standard hosted Actions runners in public repositories and Actions on self-hosted runners are free from GitHub. GitHub Free's current private hosted allowance is $12 in monthly included compute, shared with eligible cloud-sandbox usage. Owned runner hardware can have operating costs. [Actions billing](https://docs.github.com/en/actions/concepts/billing-and-usage) and [Included product usage](https://docs.github.com/en/billing/reference/product-usage-included)

The control plane caps each workspace at 20 scan creations per UTC day, 30 open jobs, two unexpired leases, 50 assets, 20 schedules, five notification channels, and 32 KiB per result. Its four Cron Triggers count toward the account-wide Free plan limit of five. Idle runner polling can dominate request usage. One runner per workspace across 100 workspaces at a 30-second interval attempts up to 288,000 requests/day before jitter. Use bounded scheduled runner sessions and check actual usage before raising limits. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

Vercel Hobby is for personal, non-commercial use. Cloudflare-only hosting uses the same app and API under Workers Static Assets. Measure Worker CPU for the largest allowed report and scheduled batch on the actual deployment before opening registration. [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)

The Worker rate-limit binding applies approximate per-location request budgets. D1 enforces job and storage-facing workspace caps exactly. The application does not change the underlying Cloudflare or GitHub billing plan.
