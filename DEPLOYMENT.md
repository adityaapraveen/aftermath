# Deployment

## Local OAuth and D1

Register a GitHub OAuth app. For a standard local port set its homepage to `http://127.0.0.1:8787` and authorization callback to `http://127.0.0.1:8787/api/v1/auth/callback`. Copy `apps/api/.dev.vars.example` to `apps/api/.dev.vars` and fill in the app client ID and secret. Use the same hostname in the browser. Local sessions use HTTP on loopback. [GitHub OAuth app guide](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)

Run `npm ci`, `npm run build`, `npm run migrate`, then `npm run dev`. After signing in, create a workspace. Register a software release or publish a TXT record for a domain asset and verify it. Queue a scan in Assets.

In Settings, issue a runner credential. Provide it through the `AFTERMATH_RUNNER_TOKEN` environment variable using your terminal or secret manager. Run the following command after building the binary in the README.

```sh
./aftermath runner start --api http://127.0.0.1:8787 --once
```

For a persistent runner, omit `--once`. The runner polls when idle. `--max-jobs` bounds a scheduled invocation. Runner tokens expire after 90 days and can be revoked. DNS ownership should be renewed every 30 days using a new challenge.

## Cloudflare

1. Use a Cloudflare Workers Free account and authenticate with `npx wrangler login`.
2. Create the database with `npx wrangler d1 create aftermath` and replace the zero database ID in `apps/api/wrangler.jsonc` with the actual ID.
3. Set `PUBLIC_ORIGIN` in the Worker config to the exact HTTPS origin. Your GitHub OAuth app's callback must be that origin followed by `/api/v1/auth/callback`. Use separate OAuth apps for local and hosted environments.
4. Store OAuth values with `npx wrangler secret put GITHUB_CLIENT_ID --config apps/api/wrangler.jsonc` and the same command for `GITHUB_CLIENT_SECRET`.
5. Run the migrations, bundle and deploy.

```sh
npm ci
npm run build
npx wrangler d1 migrations apply aftermath --remote --config apps/api/wrangler.jsonc
npx wrangler deploy --config apps/api/wrangler.jsonc
```

6. Check `/api/v1/ready`. Verify GitHub sign-in, register an asset, queue a job, run your scoped runner against the public HTTPS origin, and confirm evidence in the dashboard. If the runner reports a lease conflict, confirm the job was not cancelled or claimed again before retrying.

Keep Cloudflare and GitHub credentials in deployment secrets. `npm run deploy:check` validates the Worker bundle locally without contacting a deployment. Maintain separate Wrangler configurations and databases for staging and production. [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## Scheduled and container runners

For the included GitHub Actions workflow, set repository variables `AFTERMATH_SCANS_ENABLED=true` and `AFTERMATH_API_URL`. Add the workspace token as repository secret `AFTERMATH_RUNNER_TOKEN`. The workflow drains already queued jobs. Schedule job creation separately when Phase 3 scan policies are available. Use repository or organization budgets to cap compute spending.

```sh
docker build -f infrastructure/docker/runner.Dockerfile -t aftermath-runner .
docker run --rm -e AFTERMATH_API_URL -e AFTERMATH_RUNNER_TOKEN aftermath-runner runner start --once
```

The runner image runs as a non-root user. Provide its environment values through your deployment configuration.
