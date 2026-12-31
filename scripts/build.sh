#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/bin"
GOOS_TARGET="${GOOS:-linux}"
GOARCH_TARGET="${GOARCH:-amd64}"
BIN_NAME="drop"
if [[ "${GOOS_TARGET}" == "windows" ]]; then
  BIN_NAME="drop.exe"
fi

echo "==> [1/3] Building React frontend..."
(
  cd "${ROOT_DIR}/web"
  if [[ ! -d node_modules ]]; then
    npm ci
  fi
  npm run build
)

echo "==> [2/3] Syncing frontend assets into internal/web/dist..."
mkdir -p "${ROOT_DIR}/internal/web/dist"
find "${ROOT_DIR}/internal/web/dist" -mindepth 1 ! -name '.gitkeep' -delete
cp -r "${ROOT_DIR}/web/dist/." "${ROOT_DIR}/internal/web/dist/"

echo "==> [3/3] Compiling static Go single binary (${GOOS_TARGET}/${GOARCH_TARGET})..."
mkdir -p "${OUT_DIR}"

if command -v go >/dev/null 2>&1; then
  (
    cd "${ROOT_DIR}"
    CGO_ENABLED=0 GOOS="${GOOS_TARGET}" GOARCH="${GOARCH_TARGET}" \
      go build -trimpath -ldflags="-s -w" -o "${OUT_DIR}/${BIN_NAME}" ./cmd/drop
  )
else
  echo "    (host 'go' not found; building via golang:1.23-alpine container)"
  docker run --rm \
    -v "${ROOT_DIR}:/src" \
    -w /src \
    -e CGO_ENABLED=0 \
    -e GOOS="${GOOS_TARGET}" \
    -e GOARCH="${GOARCH_TARGET}" \
    golang:1.23-alpine \
    go build -trimpath -ldflags="-s -w" -o "/src/bin/${BIN_NAME}" ./cmd/drop
fi

ls -lh "${OUT_DIR}/${BIN_NAME}"
echo "==> Build complete: ${OUT_DIR}/${BIN_NAME}"

