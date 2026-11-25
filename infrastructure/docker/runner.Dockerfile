FROM golang:1.27.4-bookworm AS build
WORKDIR /src
COPY engine/go.mod engine/go.sum ./
RUN go mod download
COPY engine/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/aftermath ./cmd/aftermath

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/aftermath /usr/local/bin/aftermath
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/aftermath"]
