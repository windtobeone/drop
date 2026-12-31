# Drop 生产机零源码部署与运维手册

> 适用仓库：`https://github.com/windtobeone/drop`（Public）  
> 核心特点：**生产机无需拉取任何源码、无需安装 Go / Node.js 编译环境**，所有产物均由 GitHub Actions 自动测试并构建发布至 **GHCR（多架构 Docker 镜像）** 与 **GitHub Releases（多架构单二进制 + SHA256 校验）**。

---

## 1. 自动构建流水线总览

每次向 `main` 分支推送代码或打 `vX.Y.Z` 版本标签时，GitHub Actions（`.github/workflows/release.yml`）会自动执行以下闭环：

1. **质量门禁（`test`）**：运行 Go `go vet ./...`、`go test -race -count=1 ./...` 及前端 `tsc --noEmit && vite build`，全部通过才进入发布阶段。
2. **多架构 Docker 镜像（`docker`）**：构建 `linux/amd64` + `linux/arm64` 极简 Alpine 镜像（约 20~25 MB，非 root `1000:1000` 运行），推送至：
   - `ghcr.io/windtobeone/drop:latest`（每次 `main` 或正式稳定 `vX.Y.Z` 更新，预发布 RC 标签不覆写）
   - `ghcr.io/windtobeone/drop:sha-<7位提交号>`（用于精确回滚）
   - `ghcr.io/windtobeone/drop:v1.0.0` / `:1.0.0` / `:1.0`（推送 `v*` 标签时生成）
3. **多架构单二进制包（`release-binaries`）**：静态编译并发布至 GitHub Releases，附带 `SHA256SUMS`：
   - `main` 推送自动更新 `edge` 滚动预发布 Release（不覆盖稳定版 `/releases/latest`）；
   - `vX.Y.Z` 正式 Tag 创建不可变稳定版 Release（成为 `/releases/latest`）；
   - 产物：`drop-linux-amd64`、`drop-linux-arm64`、`SHA256SUMS`。

> [!IMPORTANT]
> **首次推送后必做 1 次检查（GHCR 公开权限）**  
> 首次 Actions 构建完成后，请打开 GitHub 仓库右侧 **Packages → `drop` → Package settings → Danger Zone → Change visibility**，确认镜像可见性为 **Public**。确认后所有生产机均可**免登录**直接 `docker pull ghcr.io/windtobeone/drop:latest`。

---

## 2. 部署方式一：Docker 生产部署（推荐）

生产机只需安装 Docker（支持 `amd64` 与 `arm64`），**无需拉取任何代码**。

### 2.1 一条命令快速启动（连 Compose 文件都不用）

将 `<生产机IP>` 和端口 `8090` 替换为实际生产地址后直接执行：

```bash
docker run -d \
  --name drop \
  --restart unless-stopped \
  -p 8090:8080 \
  -e DROP_PUBLIC_URL=http://<生产机IP>:8090 \
  -e DROP_MAX_FILE_SIZE=5GB \
  -e DROP_MAX_STORAGE=10GB \
  -e DROP_DEFAULT_TTL=30m \
  -v drop_tmp:/data/tmp \
  ghcr.io/windtobeone/drop:latest
```

> 若生产机内存充裕，希望临时暂存文件也完全不写物理硬盘，可将 `-v drop_tmp:/data/tmp` 替换为 `--tmpfs /data/tmp:rw,size=4g,mode=1777`。

### 2.2 使用生产 Compose 单文件管理（便于配置留档与一键升级）

只需在生产机拉取**单个** `docker-compose.prod.yml`（不拉仓库代码）：

```bash
mkdir -p /opt/drop && cd /opt/drop
curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/docker-compose.prod.yml -o docker-compose.yml

cat > .env << 'EOF'
DROP_IMAGE=ghcr.io/windtobeone/drop:latest
DROP_PORT=8090
DROP_PUBLIC_URL=http://<生产机IP>:8090
DROP_MAX_FILE_SIZE=5GB
DROP_MAX_STORAGE=10GB
DROP_DEFAULT_TTL=30m
EOF

docker compose pull && docker compose up -d
```

### 2.3 Docker 升级与版本回滚

**一键升级到最新 `latest`：**

- `docker compose` 方式：
  ```bash
  cd /opt/drop && docker compose pull && docker compose up -d
  ```
- 纯 `docker run` 方式：
  ```bash
  docker pull ghcr.io/windtobeone/drop:latest && \
  docker rm -f drop && \
  docker run -d --name drop --restart unless-stopped \
    -p 8090:8080 \
    -e DROP_PUBLIC_URL=http://<生产机IP>:8090 \
    -v drop_tmp:/data/tmp \
    ghcr.io/windtobeone/drop:latest
  ```

**精确回滚到历史版本（如 `sha-b9d7284` 或 `v1.0.0`）：**

修改 `.env` 中的 `DROP_IMAGE=ghcr.io/windtobeone/drop:sha-b9d7284` 后执行：
```bash
cd /opt/drop && docker compose pull && docker compose up -d
```

### 2.4 Docker 卸载

```bash
docker rm -f drop && docker volume rm drop_tmp
```

---

## 3. 部署方式二：物理机无 Docker 部署（单二进制 + systemd）

适用于未安装 Docker 的 Linux 生产服务器（支持 Ubuntu / Debian / CentOS / Rocky / Alma / Fedora 的 `x86_64` 与 `arm64`）。

### 3.1 一条命令安装并启动开机自启

```bash
curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | \
  sudo DROP_PORT=8090 DROP_PUBLIC_URL=http://<生产机IP>:8090 sh
```

脚本会自动完成以下全部工作：
1. 自动检测 CPU 架构（`amd64` / `arm64`）；
2. 从 GitHub Releases 下载预编译单二进制及 `SHA256SUMS` 并强制校验完整性；
3. 原子安装至 `/usr/local/bin/drop`，创建低权限系统用户 `drop` 与临时目录 `/var/lib/drop/tmp`（配置 systemd `StateDirectory=drop`，避免 `PrivateTmp=true` 遮蔽 `/var/tmp`）；
4. 仅在首次安装时生成配置 `/etc/drop/drop.env`（后续重复执行升级会保留已有配置，不覆盖你的自定义参数）；
5. 安装并启用 `/etc/systemd/system/drop.service`，自动完成健康检查。

### 3.2 安装脚本支持的参数

可在 `sudo ... sh` 前按需传入环境变量：

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DROP_VERSION` | `latest` | 指定版本：`latest`（优先最新稳定 `vX.Y.Z`，尚未发版时自动回退 `edge`）、`edge`（始终跟进 `main` 最新构建）或指定 `v1.0.0` |
| `DROP_PORT` | `8080` | 监听端口（写入 `DROP_ADDR=:<端口>`） |
| `DROP_PUBLIC_URL` | 空 | 二维码外部访问基准地址（如 `http://10.0.0.20:8090` 或 `https://drop.example.com`） |
| `DROP_DATA_DIR` | `/var/lib/drop/tmp` | 临时文件目录（避开 `/var/tmp` 以兼容 systemd `PrivateTmp=true`） |
| `DROP_MAX_FILE_SIZE` | `5GB` | 单文件上限 |
| `DROP_MAX_STORAGE` | `10GB` | 总暂存上限 |
| `DROP_DEFAULT_TTL` | `30m` | 默认自动清理过期时间 |
| `DROP_TLS_CERT` / `DROP_TLS_KEY` | 空 | 物理机直接启用内置 HTTPS 的证书与私钥路径 |
| `GITHUB_PROXY` | 空 | 可选下载加速前缀（如 `https://gh-proxy.com/`，用于国内受限网络） |

**安装指定版本示例：**
```bash
curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | \
  sudo DROP_VERSION=v1.0.0 DROP_PORT=8090 sh
```

### 3.3 物理机升级、运维与卸载

- **原地升级（保留 `/etc/drop/drop.env` 配置）**：直接重新执行安装命令即可：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | sudo sh
  ```
- **修改配置并生效**：
  ```bash
  sudo vim /etc/drop/drop.env
  sudo systemctl restart drop
  ```
- **查看状态与实时日志**：
  ```bash
  sudo systemctl status drop
  sudo journalctl -u drop -f
  ```
- **彻底卸载**：
  ```bash
  curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | sudo sh -s -- --uninstall
  ```

---

## 4. HTTPS 与反向代理配置（Nginx / Caddy）

Drop 原生兼容纯 HTTP 与 HTTPS，生产环境可任选其一：

### 4.1 方案 A：Nginx 反向代理（最常见）

> [!CAUTION]
> **必须关闭请求/响应缓冲并放开上传体积与超时**，否则上传 5GB 大文件会被 Nginx 拒绝（413）或触发零落盘 `io.Pipe` 卡顿！

```nginx
server {
    listen 443 ssl http2;
    server_name drop.example.com;

    ssl_certificate     /etc/nginx/certs/drop.crt;
    ssl_certificate_key /etc/nginx/certs/drop.key;

    # 允许大文件上传且关闭 Nginx 落盘缓冲（关键！）
    client_max_body_size 0;
    proxy_request_buffering off;
    proxy_buffering off;

    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;

        # WebSocket 升级头（在线设备雷达必需）
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 大文件流式传输防超时
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

配置反向代理后，请将 `DROP_PUBLIC_URL` 设为 `https://drop.example.com`（确保扫码二维码直接走域名）。

### 4.2 方案 B：Drop 内置 HTTPS（无 Nginx）

- **Docker 方式**：挂载证书目录并在 `.env` / 环境变量中配置：
  ```bash
  -v /etc/drop/certs:/certs:ro \
  -e DROP_TLS_CERT=/certs/cert.pem \
  -e DROP_TLS_KEY=/certs/key.pem \
  -e DROP_PUBLIC_URL=https://<域名或IP>:8443 \
  -p 8443:8080
  ```
- **物理机方式**：在 `/etc/drop/drop.env` 中设置 `DROP_ADDR=:8443`、`DROP_TLS_CERT` 与 `DROP_TLS_KEY`，然后 `sudo systemctl restart drop`。

---

## 5. 防火墙与网络放行清单

- **Ubuntu / Debian（UFW）**：
  ```bash
  sudo ufw allow 8090/tcp
  ```
- **CentOS / Rocky / Alma（firewalld）**：
  ```bash
  sudo firewall-cmd --permanent --add-port=8090/tcp
  sudo firewall-cmd --reload
  ```
- **跨网段 / NAT 映射场景**（如虚拟机 NAT 映射或内网多网卡）：
  - 务必设置 `DROP_PUBLIC_URL=http://<局域网可达IP>:<映射端口>`，否则手机扫码可能拿到容器内部 IP（如 `172.x.x.x`）。

---

## 6. 上线验收与故障排查

### 6.1 一键健康验收命令

```bash
# 1. 健康检查（预期返回 {"status":"ok"}）
curl -fsS http://127.0.0.1:8090/api/health

# 2. 查看版本号、容量配额与扫码基址
curl -fsS http://127.0.0.1:8090/api/info
```

### 6.2 常见问题速查

| 现象 | 排查与解决 |
| :--- | :--- |
| `docker pull ghcr.io/windtobeone/drop:latest` 报 `denied` | 检查 GitHub 仓库右侧 `Packages → drop → Package settings` 是否已设为 **Public** |
| 手机扫码打不开或跳转到 `172.x.x.x` | 设置 `DROP_PUBLIC_URL=http://<宿主机真实局域网IP>:<端口>` 并重启服务 |
| 经 Nginx 代理后大文件上传报 `413` 或进度卡住 | 检查 Nginx 是否配置了 `client_max_body_size 0;`、`proxy_request_buffering off;`、`proxy_buffering off;` |
| 雷达一直显示“重连中” | 检查反向代理是否透传了 WebSocket 头 `Upgrade` 与 `Connection "upgrade"` |
| 服务重启后旧暂存文件消失 | 属预期设计：Drop 暂存条目索引纯内存维护，重启后不会保留旧条目；`DROP_CLEAN_ON_START=true`（默认）会在启动时清场防止残留孤儿磁盘文件，仅在与其他目录共用挂载时才需设为 `false` |

