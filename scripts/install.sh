#!/usr/bin/env sh
# Drop 生产物理机零源码一键安装 / 升级 / 卸载脚本
# 用法：
#   安装或升级：
#     curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | sudo DROP_PORT=8090 DROP_PUBLIC_URL=http://<生产机IP>:8090 sh
#   卸载：
#     curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | sudo sh -s -- --uninstall

set -eu

REPO="${DROP_REPO:-windtobeone/drop}"
VERSION="${DROP_VERSION:-latest}"
GITHUB_PROXY="${GITHUB_PROXY:-}"
BIN_PATH="/usr/local/bin/drop"
ENV_DIR="/etc/drop"
ENV_FILE="${ENV_DIR}/drop.env"
SERVICE_FILE="/etc/systemd/system/drop.service"

DROP_PORT="${DROP_PORT:-8080}"
DROP_PUBLIC_URL="${DROP_PUBLIC_URL:-}"
DROP_DATA_DIR="${DROP_DATA_DIR:-/var/lib/drop/tmp}"
DROP_MAX_FILE_SIZE="${DROP_MAX_FILE_SIZE:-5GB}"
DROP_MAX_STORAGE="${DROP_MAX_STORAGE:-10GB}"
DROP_DEFAULT_TTL="${DROP_DEFAULT_TTL:-30m}"
DROP_MAX_TTL="${DROP_MAX_TTL:-24h}"
DROP_TLS_CERT="${DROP_TLS_CERT:-}"
DROP_TLS_KEY="${DROP_TLS_KEY:-}"

log() {
  printf '[drop-install] %s\n' "$*"
}

die() {
  printf '[drop-install] ERROR: %s\n' "$*" >&2
  exit 1
}

read_env_value() {
  key="$1"
  file="$2"
  [ -f "${file}" ] || return 0
  awk -F= -v k="${key}" '
    $0 ~ "^[[:space:]]*" k "=" {
      val = substr($0, index($0, "=") + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      if ((substr(val, 1, 1) == "\"" && substr(val, length(val), 1) == "\"") ||
          (substr(val, 1, 1) == "\x27" && substr(val, length(val), 1) == "\x27")) {
        val = substr(val, 2, length(val) - 2)
      }
      print val
      exit
    }
  ' "${file}"
}

if [ "$(id -u)" -ne 0 ]; then
  die "请使用 root 或 sudo 运行此脚本"
fi

# Handle --uninstall
if [ "${1:-}" = "--uninstall" ]; then
  log "正在停止并移除 Drop 服务..."
  if command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now drop >/dev/null 2>&1 || true
    rm -f "${SERVICE_FILE}"
    systemctl daemon-reload || true
  fi
  rm -f "${BIN_PATH}"
  log "已移除 ${BIN_PATH} 与 ${SERVICE_FILE}"
  log "配置文件 ${ENV_FILE} 与临时目录 ${DROP_DATA_DIR} 已保留，如需彻底清理请手动删除。"
  exit 0
fi

# Detect OS & CPU architecture
OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
[ "${OS}" = "linux" ] || die "仅支持 Linux 生产主机（当前：${OS}）"

RAW_ARCH="$(uname -m)"
case "${RAW_ARCH}" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) die "不支持的 CPU 架构：${RAW_ARCH}（支持 amd64 / arm64）" ;;
esac

# Build download base URL (supports optional mirror prefix via GITHUB_PROXY).
# When DROP_VERSION=latest, try stable SemVer /releases/latest first; if no stable release exists yet, fall back to rolling 'edge'.
make_base_url() {
  ver="$1"
  if [ "${ver}" = "latest" ]; then
    u="https://github.com/${REPO}/releases/latest/download"
  else
    u="https://github.com/${REPO}/releases/download/${ver}"
  fi
  if [ -n "${GITHUB_PROXY}" ]; then
    PROXY_CLEAN="${GITHUB_PROXY%/}"
    u="${PROXY_CLEAN}/${u}"
  fi
  printf '%s' "${u}"
}

ASSET="drop-linux-${ARCH}"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

download_file() {
  url="$1"
  out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 3 --retry-delay 2 "${url}" -o "${out}"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "${out}" "${url}"
  else
    die "未找到 curl 或 wget，请先安装其中一个工具"
  fi
}

BASE_URL="$(make_base_url "${VERSION}")"
log "检测到系统：linux/${ARCH}，正在下载 ${ASSET} (${VERSION})..."
if ! download_file "${BASE_URL}/SHA256SUMS" "${TMP_DIR}/SHA256SUMS"; then
  if [ "${VERSION}" = "latest" ]; then
    log "尚未发布稳定 SemVer 版本，自动回退至滚动构建通道 (edge)..."
    BASE_URL="$(make_base_url "edge")"
    download_file "${BASE_URL}/SHA256SUMS" "${TMP_DIR}/SHA256SUMS"
  else
    die "下载校验文件失败：${BASE_URL}/SHA256SUMS"
  fi
fi
download_file "${BASE_URL}/${ASSET}" "${TMP_DIR}/${ASSET}"

# Verify SHA256 checksum strictly
EXPECTED_SHA="$(awk -v f="${ASSET}" '$2 == f || $2 == ("*" f) { print $1; exit }' "${TMP_DIR}/SHA256SUMS")"
[ -n "${EXPECTED_SHA}" ] || die "SHA256SUMS 中未找到 ${ASSET} 的校验值"

if command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
elif command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA="$(shasum -a 256 "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
else
  die "未找到 sha256sum 或 shasum，无法校验二进制完整性"
fi

if [ "${EXPECTED_SHA}" != "${ACTUAL_SHA}" ]; then
  die "SHA256 校验失败！期望=${EXPECTED_SHA} 实际=${ACTUAL_SHA}"
fi
log "SHA256 校验通过 (${ACTUAL_SHA})"

# Create dedicated unprivileged system user 'drop'
RUN_USER="drop"
RUN_GROUP="drop"
if ! id "${RUN_USER}" >/dev/null 2>&1; then
  if command -v useradd >/dev/null 2>&1; then
    useradd --system --no-create-home --shell /usr/sbin/nologin "${RUN_USER}" 2>/dev/null || \
      useradd -r -M -s /sbin/nologin "${RUN_USER}" 2>/dev/null || true
  elif command -v adduser >/dev/null 2>&1; then
    adduser --system --group --no-create-home "${RUN_USER}" 2>/dev/null || true
  fi
fi
if ! id "${RUN_USER}" >/dev/null 2>&1; then
  RUN_USER="nobody"
  if getent group nogroup >/dev/null 2>&1; then
    RUN_GROUP="nogroup"
  else
    RUN_GROUP="nobody"
  fi
else
  RUN_GROUP="$(id -gn "${RUN_USER}")"
fi

# Install binary atomically
install -m 0755 "${TMP_DIR}/${ASSET}" "${BIN_PATH}"

# Prepare runtime directories & config (preserve existing drop.env on upgrade)
mkdir -p "${ENV_DIR}"
EFFECTIVE_DATA_DIR="${DROP_DATA_DIR}"

if [ ! -f "${ENV_FILE}" ]; then
  cat > "${ENV_FILE}" << EOF
DROP_ADDR=:${DROP_PORT}
DROP_PUBLIC_URL=${DROP_PUBLIC_URL}
DROP_DATA_DIR=${DROP_DATA_DIR}
DROP_MAX_FILE_SIZE=${DROP_MAX_FILE_SIZE}
DROP_MAX_STORAGE=${DROP_MAX_STORAGE}
DROP_DEFAULT_TTL=${DROP_DEFAULT_TTL}
DROP_MAX_TTL=${DROP_MAX_TTL}
DROP_CLEAN_ON_START=true
DROP_TLS_CERT=${DROP_TLS_CERT}
DROP_TLS_KEY=${DROP_TLS_KEY}
EOF
  chmod 0644 "${ENV_FILE}"
  log "已生成配置文件：${ENV_FILE}"
else
  EXISTING_DIR="$(read_env_value DROP_DATA_DIR "${ENV_FILE}" || true)"
  if [ -n "${EXISTING_DIR}" ]; then
    EFFECTIVE_DATA_DIR="${EXISTING_DIR}"
  fi
  log "检测到已有配置 ${ENV_FILE}，升级期间保留原配置（数据目录：${EFFECTIVE_DATA_DIR}）"
fi

mkdir -p "${EFFECTIVE_DATA_DIR}"
chown -R "${RUN_USER}:${RUN_GROUP}" "${EFFECTIVE_DATA_DIR}"

# Install systemd service unit if systemd is available
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  cat > "${SERVICE_FILE}" << EOF
[Unit]
Description=Drop - LAN Dual-Mode Temporary File Transfer Service
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
Group=${RUN_GROUP}
StateDirectory=drop
WorkingDirectory=/var/lib/drop
EnvironmentFile=-${ENV_FILE}
ExecStart=${BIN_PATH}
Restart=on-failure
RestartSec=3

NoNewPrivileges=true
PrivateTmp=true
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable drop >/dev/null 2>&1 || true
  systemctl restart drop

  # Verify health endpoint briefly (supports quoted env values, custom bind host, TLS, and curl/wget)
  RAW_ADDR="$(read_env_value DROP_ADDR "${ENV_FILE}" || true)"
  RAW_ADDR="${RAW_ADDR:-:${DROP_PORT}}"
  CHECK_PORT="${RAW_ADDR##*:}"
  CHECK_PORT="${CHECK_PORT:-${DROP_PORT}}"
  BIND_HOST="${RAW_ADDR%:*}"
  if [ -z "${BIND_HOST}" ] || [ "${BIND_HOST}" = "0.0.0.0" ] || [ "${BIND_HOST}" = "[::]" ] || [ "${BIND_HOST}" = "::" ]; then
    CHECK_HOST="127.0.0.1"
  else
    CHECK_HOST="${BIND_HOST}"
  fi

  CHECK_CERT="$(read_env_value DROP_TLS_CERT "${ENV_FILE}" || true)"
  CHECK_KEY="$(read_env_value DROP_TLS_KEY "${ENV_FILE}" || true)"
  SCHEME="http"
  if [ -n "${CHECK_CERT}" ] && [ -n "${CHECK_KEY}" ]; then
    SCHEME="https"
  fi
  HEALTH_URL="${SCHEME}://${CHECK_HOST}:${CHECK_PORT}/api/health"

  OK=0
  for _ in 1 2 3 4 5; do
    if command -v curl >/dev/null 2>&1; then
      if curl -fsSk "${HEALTH_URL}" >/dev/null 2>&1; then
        OK=1
        break
      fi
    elif command -v wget >/dev/null 2>&1; then
      if wget -qO- --no-check-certificate "${HEALTH_URL}" >/dev/null 2>&1; then
        OK=1
        break
      fi
    fi
    sleep 1
  done

  if [ "${OK}" -eq 1 ]; then
    log "Drop 启动成功并已通过健康检查 (${HEALTH_URL})"
  else
    log "Drop 服务已启动，请运行 'systemctl status drop' 或 'journalctl -u drop -n 30' 确认监听状态"
  fi
else
  log "未检测到 systemd，二进制已安装至 ${BIN_PATH}，可直接执行：${BIN_PATH} -addr :${DROP_PORT}"
fi
