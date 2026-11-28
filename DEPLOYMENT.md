# Deployment

## Local

Run `npm ci`, `npm run migrate`, and `npm run dev` from the repository root. Open the [sample dashboard](http://127.0.0.1:8787/demo) to explore synthetic findings. For sign-in, register a local GitHub OAuth app with the callback `http://127.0.0.1:8787/api/v1/auth/callback`. Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars`, enter the client ID and secret, and restart the Worker. Use the same hostname in the browser and the OAuth callback. [GitHub OAuth setup](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)

## Production with Vercel and Cloudflare

Vercel serves the SPA and forwards `/api/*` to the Worker. Browser sessions, CSRF checks, and GitHub OAuth share a single public origin. D1 stores workspace state. Cron Triggers handle scheduling and notification delivery. [Vercel rewrites](https://vercel.com/docs/routing/rewrites)

1. Authenticate with `npx wrangler login`. Create a production database with `npx wrangler d1 create aftermath` and replace the placeholder `database_id` in your deployment copy of `apps/api/wrangler.jsonc`.
2. Link the repository root to the production project with `npx vercel link`. Set `PUBLIC_ORIGIN` in the Worker config to the exact public HTTPS origin assigned to that project. Register a separate production GitHub OAuth app with the public origin followed by `/api/v1/auth/callback` as its callback. A preview alias needs its own API and OAuth configuration to support sign-in.
3. Set both OAuth credentials as Worker secrets with `npx wrangler secret put GITHUB_CLIENT_ID --config apps/api/wrangler.jsonc` and the same command for `GITHUB_CLIENT_SECRET`.
4. From the root, migrate D1, build the app, and deploy. Confirm `/api/v1/ready` on the Worker URL printed by Wrangler.

```sh
npm ci
npm run build
npx wrangler d1 migrations apply aftermath --remote --config apps/api/wrangler.jsonc
npx wrangler deploy --config apps/api/wrangler.jsonc
```

5. Set the Vercel production variable `AFTERMATH_WORKER_ORIGIN` to the bare Worker HTTPS origin, then deploy the production alias.

```sh
npx vercel env add AFTERMATH_WORKER_ORIGIN production
npx vercel deploy --prod
```

6. On the production Vercel alias, check `/demo`, `/api/v1/ready` and `/app`. Sign in, create a workspace, register a software release, queue a scan, and run a scoped runner. Confirm that the finding and evidence appear. Authenticated API responses use `Cache-Control: no-store`.

For Cloudflare-only hosting, follow the Worker steps and use the Worker HTTPS origin as `PUBLIC_ORIGIN`. The Worker serves the static app. `npm run deploy:check` validates the Worker bundle locally. Separate staging and production credentials and database bindings. [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## Recovery

Query the current D1 Time Travel bookmark with `npx wrangler d1 time-travel info aftermath --config <production-config>`. The command records a restore point without modifying the database. To rehearse a recovery, create an isolated database, apply all migrations, and seed synthetic rows. Capture its bookmark, change a fixture row, restore using `wrangler d1 time-travel restore <rehearsal-db> --bookmark=<bookmark> --config <rehearsal-config>`, and verify the original value and migration list. A real production restore overwrites changes in the selected database since the bookmark. Capture its current bookmark and pause scan writers before a planned recovery. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)

## Integrations and runner

- **GitHub App.** Register a separate App with repository Metadata read, Contents read, Checks write, and Pull requests read. Subscribe to push, pull request, installation, and installation repository events. Point the webhook at `/api/v1/integrations/github/webhook` on the public origin. Set `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY` (convert GitHub's key to unencrypted PKCS#8 before placing it in the secrets store), and `GITHUB_WEBHOOK_SECRET`. In Settings, link your own personal installation and enroll the repositories you want checked. [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app)
- **Notifications.** Set a random 32-byte hex `NOTIFICATION_KEY` as a Worker secret. It encrypts channel credentials. Configure the optional HTTPS `NOTIFICATION_WEBHOOK_ORIGIN` for signed generic outbound webhooks. Telegram and Discord use their fixed provider endpoints. Configure channels in Settings. Back up the encryption key securely or re-enter channel credentials after replacing it.
- **Runner.** Set the runner token issued in Settings as `AFTERMATH_RUNNER_TOKEN`. Set `AFTERMATH_API_URL` to the public origin. `aftermath login` verifies the token. `aftermath sync` drains queued jobs and exits. Use `aftermath runner start` for a persistent runner or `--once --max-jobs 10` for scheduled compute. The token expires after 90 days and can be revoked earlier. Renew domain proofs every 30 days.
- **GitHub Actions.** Enable the included daily drain with `AFTERMATH_SCANS_ENABLED=true` and `AFTERMATH_API_URL` as repository variables and `AFTERMATH_RUNNER_TOKEN` as a repository secret. Workspace schedules enqueue jobs independently. Use more frequent or continuous runner sessions when low scan latency matters.

```sh
docker build -f infrastructure/docker/runner.Dockerfile -t aftermath-runner .
docker run --rm -e AFTERMATH_API_URL -e AFTERMATH_RUNNER_TOKEN aftermath-runner sync
```

## Registration controls

The Worker limits OAuth entry and callback requests to 12 per minute per observed IP and admits up to 100 GitHub identities per database. Set `SIGNUP_GITHUB_IDS` to comma-separated immutable numeric GitHub user IDs to restrict new sign-ups. An empty allowlist closes new registrations. Existing accounts can still sign in.

For an interactive challenge, configure a hostname-bound Cloudflare Turnstile widget. Set `TURNSTILE_SITE_KEY` as a Worker variable and `TURNSTILE_SECRET_KEY` as a Worker secret, then deploy both together. Aftermath verifies the token, action and configured public hostname with Siteverify before creating OAuth state. The widget is optional for private deployments. The Vercel config allows the challenge script and frame on the sign-in route. [Turnstile server-side validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)

## GitHub organization installations

Install the same configured GitHub App on an approved organization repository, then open **Settings → GitHub App**, choose **Organization**, and enter the installation ID. The workspace owner authorizes `read:org` in GitHub OAuth. Aftermath binds the callback to the signed-in workspace owner and the installation identified in the request. It verifies that GitHub reports an active `admin` membership in that exact organization and drops the user token after verification. The organization must permit both apps under its GitHub policy. A private, personal GitHub App that cannot be installed on the organization needs an organization-owned or appropriately registered App before this flow can succeed. [GitHub membership API](https://docs.github.com/en/rest/orgs/members#get-an-organization-membership-for-the-authenticated-user)
