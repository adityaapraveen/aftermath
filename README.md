# Aftermath

**Know what breaks next.**

Aftermath inspects TLS certificates and published software support dates, then puts verified findings on a timeline. The native Go CLI runs independently. A Go runner can also claim jobs from the Cloudflare control plane and upload evidence.

## Scan from a source checkout

Requires Go 1.27.4.

```sh
cd engine
go build -o aftermath ./cmd/aftermath
./aftermath scan tls --domain example.com
./aftermath scan lifecycle --product nodejs --version 22 --format json
./aftermath scan lifecycle --path .. --offline --format json
./aftermath scan --config ../examples/local-scan.json --fail-on high
```

The CLI returns 0 on success, 1 when an observation meets the chosen severity threshold, and 2 on errors. Operational errors take precedence over the threshold result. The scanner uses the system CA store for TLS. Offline mode discovers repository pins and skips network requests. The hosted workflow requires a DNS ownership proof for domain scans.

The lifecycle scanner reads endoflife.date API v1, caches product data in-process for one hour, and matches the longest documented release cycle. For Java, the selected distribution is Eclipse Temurin. Static discovery reads exact pins from a limited set of manifests. A discovered pin is a configuration hint, and it can differ from the version running in production.

## Run the dashboard

Requires Node.js 22.23.2 or a compatible newer LTS release.

```sh
npm ci
npm run build
npm run migrate
npm run dev
```

Open [the local dashboard](http://127.0.0.1:8787). The landing page has a labelled synthetic interactive timeline. Create a GitHub OAuth application to sign in with a real identity. See [Deployment](DEPLOYMENT.md) for local credentials, Cloudflare deployment and connecting a runner.

## Phase 1 status

The first slice covers GitHub OAuth, scoped workspaces, domain verification, software registration, leases, real TLS and lifecycle observations, evidence-backed findings, status history and the interactive dashboard. Repository installation, notifications, blast radius, additional scanners, numeric scores and binary releases are staged in the [engineering checklist](IMPLEMENTATION_PLAN.md).

[Architecture](ARCHITECTURE.md) · [API](API.md) · [Threat model](THREAT_MODEL.md) · [Free-tier limits](FREE_TIER_BUDGET.md) · [Contributing](CONTRIBUTING.md)
