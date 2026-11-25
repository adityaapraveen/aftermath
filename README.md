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
./aftermath scan --config ../examples/local-scan.json --format json > scan.json
./aftermath report scan.json
```

For discovery without network calls, add `--offline`, for example `./aftermath scan --path . --offline --format json`. Use `--fail-on high` to gate CI. Exit code 0 means the scan completed, 1 means findings met the threshold, and 2 means an input or scan operation failed. Operational errors take precedence. Hosted domain scans require proof of ownership. The supported input formats and remaining work are in the [engineering checklist](IMPLEMENTATION_PLAN.md).

## Install a release archive

When a release is available, download the archive for your OS and architecture and both checksum files from its GitHub release page. Verify the signature with Cosign and then verify the downloaded archive against the checksum file. Replace the example tag below with the release tag. After verification, extract `aftermath` or `aftermath.exe` and put it on your PATH. [GoReleaser signature verification](https://goreleaser.com/customization/sign/sign/)

```sh
cosign verify-blob --bundle checksums.txt.sigstore.json \
  --certificate-identity 'https://github.com/adityaapraveen/aftermath/.github/workflows/release.yml@refs/tags/v1.2.3' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' checksums.txt
sha256sum --check --ignore-missing checksums.txt
```

[Architecture](ARCHITECTURE.md) · [API](API.md) · [Risk scoring](RISK_ENGINE.md) · [Threat model](THREAT_MODEL.md) · [Free-tier limits](FREE_TIER_BUDGET.md) · [Contributing](CONTRIBUTING.md)
