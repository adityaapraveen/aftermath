# ADR 0001 — Native scanner and D1 leases

Use a Go modular monolith and HTTP job claims. A D1 update elects a lease owner and a D1 batch commits results and findings. Drizzle is used for typed reads, with explicit SQL for compare-and-set operations. The scanner can run independently of Cloudflare and only one store needs reconciliation. At higher load, consider a Worker-side delivery mechanism. [D1 batch semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/) and [Drizzle D1](https://orm.drizzle.team/docs/sqlite/connect-cloudflare-d1)
