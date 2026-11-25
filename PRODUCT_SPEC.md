# Aftermath product spec

**Know what breaks next.**

A TLS deadline concerns the certificate observed on the wire. A support deadline concerns vendor policy. Aftermath places both on a timeline and preserves the evidence behind each observation.

[ssl_exporter](https://github.com/ribbybibby/ssl_exporter) exposes TLS metrics for Prometheus. [Uptime Kuma](https://github.com/louislam/uptime-kuma) tracks uptime and certificate expiry. [Renovate](https://github.com/renovatebot/renovate) automates dependency updates. Aftermath's proposed differentiation is a shared timeline for heterogeneous deadlines with an audit trail and explicit paths from deadlines to affected services. Phase 1 validates the shared evidence model.
