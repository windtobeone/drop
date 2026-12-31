#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/bin"
GOOS_TARGET="${GOOS:-linux}"
GOARCH_TARGET="${GOARCH:-amd64}"
BUILD_VERSION="${BUILD_VERSION:-$(git -C "${ROOT_DIR}" describe --tags --always --dirty 2>/dev/null || echo 1.0.0-local)}"
BIN_NAME="drop"
if [[ "${GOOS_TARGET}" == "windows" ]]; then
  BIN_NAME="drop.exe"
fi

echo "==> [1/3] Building React frontend..."
(
  cd "${ROOT_DIR}/web"
  if [[ ! -d node_modules || package-lock.json -nt node_modules/.package-lock.json ]]; then
    npm ci
  fi
  npm run build
)

echo "==> [2/3] Syncing frontend assets into internal/web/dist..."
mkdir -p "${ROOT_DIR}/internal/web/dist"
find "${ROOT_DIR}/internal/web/dist" -mindepth 1 ! -name '.gitkeep' -delete
cp -r "${ROOT_DIR}/web/dist/." "${ROOT_DIR}/internal/web/dist/"

echo "==> [3/3] Compiling static Go single binary (${GOOS_TARGET}/${GOARCH_TARGET}, version=${BUILD_VERSION})..."
mkdir -p "${OUT_DIR}"
LDFLAGS="-s -w -X drop/internal/config.Version=${BUILD_VERSION}"

if command -v go >/dev/null 2>&1; then
  (
    cd "${ROOT_DIR}"
    CGO_ENABLED=0 GOOS="${GOOS_TARGET}" GOARCH="${GOARCH_TARGET}" \
      go build -trimpath -ldflags="${LDFLAGS}" -o "${OUT_DIR}/${BIN_NAME}" ./cmd/drop
  )
else
  echo "    (host 'go' not found; building via golang:1.23.6-alpine3.21 container)"
  docker run --rm \
    -v "${ROOT_DIR}:/src" \
    -w /src \
    -e CGO_ENABLED=0 \
    -e GOOS="${GOOS_TARGET}" \
    -e GOARCH="${GOARCH_TARGET}" \
    golang:1.23.6-alpine3.21 \
    go build -trimpath -ldflags="${LDFLAGS}" -o "/src/bin/${BIN_NAME}" ./cmd/drop
fi

ls -lh "${OUT_DIR}/${BIN_NAME}"
echo "==> Build complete: ${OUT_DIR}/${BIN_NAME}"
