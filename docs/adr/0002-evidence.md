# ADR 0002 — Evidence and finding identity

TLS evidence is the observed certificate followed by explicit hostname and chain validation. Expiry is a possible future failure with renewal uncertainty. End-of-support dates come from a matched release in the [endoflife.date API](https://endoflife.date/docs/api/v1/).

Use workspace, asset, detector and issue kind as stable finding identity. Each Phase 1 issue maps to one resource per asset. Later detectors with multiple resources must include a resource key. Preserve acknowledgement across repeats. Resolve only after a conclusive observation and reopen when evidence returns.
