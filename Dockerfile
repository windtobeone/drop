# Stage 1: Build React frontend on native build host (avoids slow QEMU emulation for arm64)
FROM --platform=$BUILDPLATFORM node:20-alpine AS frontend-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Cross-compile static Go single binary with embedded frontend
FROM --platform=$BUILDPLATFORM golang:1.23-alpine AS backend-builder
ARG TARGETOS=linux
ARG TARGETARCH=amd64
ARG BUILD_VERSION=1.0.0
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN rm -rf internal/web/dist/* && mkdir -p internal/web/dist
COPY --from=frontend-builder /src/web/dist/ ./internal/web/dist/
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w -X drop/internal/config.Version=${BUILD_VERSION}" \
    -o /out/drop ./cmd/drop

# Stage 3: Minimal multi-arch runtime image
FROM alpine:latest
ARG BUILD_VERSION=1.0.0

LABEL org.opencontainers.image.title="Drop" \
      org.opencontainers.image.description="LAN dual-mode zero-disk & auto-cleanup temporary file transfer service" \
      org.opencontainers.image.source="https://github.com/windtobeone/drop" \
      org.opencontainers.image.version="${BUILD_VERSION}"

RUN apk add --no-cache ca-certificates tzdata wget \
    && addgroup -S drop \
    && adduser -S -G drop drop \
    && mkdir -p /data/tmp \
    && chown -R drop:drop /data

WORKDIR /app
COPY --from=backend-builder /out/drop /usr/local/bin/drop

USER drop
EXPOSE 8080

ENV DROP_ADDR=":8080" \
    DROP_DATA_DIR="/data/tmp" \
    DROP_MAX_FILE_SIZE="5GB" \
    DROP_MAX_STORAGE="10GB" \
    DROP_DEFAULT_TTL="30m" \
    DROP_MAX_TTL="24h" \
    DROP_CLEAN_ON_START="true"

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -qO- --no-check-certificate http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/drop"]
