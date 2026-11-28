# Threat model

- Browser sessions use opaque hashed tokens, HTTP-only SameSite cookies and same-origin mutation checks. OAuth uses single-use browser-bound state and PKCE.
- Every resource read and mutation is workspace-scoped. In D1, tenant-qualified foreign keys prevent cross-workspace references.
- Runners use hashed revocable credentials and distinct per-attempt lease tokens. A result is attributable to a runner. A compromised runner can submit false evidence in its own workspace.
- Domain proof is an expiring unique TXT challenge. The Worker queries a fixed DNS resolver. DNS control proves control of the name and can point at any address. Quotas and narrow scanner capabilities reduce residual misuse.
- Hosted TLS is restricted to port 443. The scanner resolves an absolute DNS name, validates every result, pins the connection to one validated address and applies a deadline. There are no HTTP requests from the TLS scanner. Reject both private and special-purpose addresses. Network-layer egress controls are recommended on hosted runners.
- Lifecycle requests are bounded and use allowlisted products and same-origin HTTPS redirects. A policy feed can still contain inaccurate data. Preserve source and verification time.
- Local static discovery treats filesystem contents as data. Hosted workflows never execute repository code or accept repository paths as arguments.

Organization linking adds an opt-in GitHub OAuth consent step with `read:org`. The Worker binds the single-use grant to the workspace owner and installation ID, checks the issuer's active admin membership for the installation's organization, and discards the OAuth token after the request. Repository reviews accept bounded static manifest data, keep dependency advisory lookups on GitHub, and place detailed evidence behind workspace authorization. The CLI's optional OTLP exporter reports detector, outcome and duration to its configured collector.
