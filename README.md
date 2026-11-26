# Aftermath

**Know what breaks next.**

Aftermath brings TLS deadlines, DNS changes, software lifecycle policies, dependency advisories, cron timing, API contract drift, and credential rotation into one evidence-backed timeline. Run the Go CLI independently or connect a scoped runner to the Cloudflare Worker and D1 control plane.

## Run the dashboard

Requires Node.js 22.23.2 or a compatible newer LTS release.

```sh
npm ci
npm run migrate
npm run dev
```

Open [the interactive sample dashboard](http://127.0.0.1:8787/demo) to explore synthetic data. See [Deployment](DEPLOYMENT.md) to connect GitHub, run real scans, or host the application with Vercel and Cloudflare.

## Install the CLI from source

Requires Go 1.27.4.

```sh
cd engine
go build -o aftermath ./cmd/aftermath
./aftermath scan tls --domain example.com
./aftermath scan dns --domain example.com --expected A
./aftermath scan lifecycle --product nodejs --version 22
./aftermath scan dependencies --path .
./aftermath scan cron --path ../.github/workflows
./aftermath scan cron --expression '*/5 * * * *' --duration 12 --complete-within 8 --window 7
./aftermath scan cron conflicts --config ../examples/cron-groups.json
./aftermath scan --config ../examples/local-scan.json --format json > scan.json
./aftermath report scan.json
```

For discovery without network calls, add `--offline`, for example `./aftermath scan --path . --offline --format json`. Use `--fail-on high` to gate CI. Exit code 0 means the scan completed, 1 means findings met the threshold, and 2 means an input or scan operation failed. Operational errors take precedence. Hosted domain scans require proof of ownership. The supported input formats and remaining work are in the [engineering checklist](IMPLEMENTATION_PLAN.md).

Cron assets can also specify a maximum runtime, completion deadline after start, minimum interval, and a simulation window of up to 90 days. Existing runners keep scanning basic cron assets. Use a runner that advertises `cron-policy` for assets with these settings. The standalone `cron conflicts` command compares scheduled run windows for up to six jobs in each named resource group and reports the first overlap for each pair. It uses configured durations as estimates.

Dependency scans use OSV for advisories and collect optional release and upstream activity metadata from deps.dev, the npm registry, and GitHub. The newer default version is an upgrade candidate. Consult the advisory before treating it as a fix.

## Install a release archive

Download the archive for your OS and architecture, `checksums.txt`, and `checksums.txt.sig` from the GitHub release. Use the [repository signing key](keys/cli-release.allowed_signers) from a trusted checkout at the release tag. Verify the signature over the checksum file, then verify the downloaded archive. Extract `aftermath` or `aftermath.exe` and put it on your PATH.

```sh
ssh-keygen -Y verify -f keys/cli-release.allowed_signers -I aftermath-release \
  -n aftermath-cli-release -s checksums.txt.sig < checksums.txt
sha256sum --check --ignore-missing checksums.txt
```

[Architecture](ARCHITECTURE.md) · [API](API.md) · [Risk scoring](RISK_ENGINE.md) · [Threat model](THREAT_MODEL.md) · [Free-tier limits](FREE_TIER_BUDGET.md) · [Contributing](CONTRIBUTING.md)
