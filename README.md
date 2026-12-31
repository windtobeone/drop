# Drop · 局域网双模式临时传输系统

轻量、免登录、HTTP / HTTPS 100% 一致可用的局域网文件与文本互传服务。借鉴 PairDrop 极简直观的设备雷达交互，融合**零落盘内存管道直通**与**自动清理临时暂存**两种模式，单二进制开箱即用。

> 完整系统架构、状态机与 API 契约文档见：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)  
> 生产机零源码部署与运维手册（Docker / 物理机 / Nginx 反代 / 回滚）见：[docs/PRODUCTION_DEPLOY.md](docs/PRODUCTION_DEPLOY.md)

---

## 核心特性

* **HTTP / HTTPS 全环境兼容**：不依赖脆弱的 WebRTC 与安全上下文 API；纯内网 `http://192.168.x.x:8080` 与 `https://` 下均可满速流式上传、浏览器原生断点下载、一键复制剪贴板与离线生成二维码。
* **双模式传输合一**：
  * **零落盘直通模式（`pipe`）**：双端在线点对点互传时，后端纯内存 `io.Pipe` 实时桥接上传流与下载流，**0 字节写盘**、不爆浏览器内存。
  * **临时暂存模式（`temp`）**：支持发完即走、一传多、扫码/6 位取件码直下、HTTP `Range` 断点续传，并通过四重机制自动清理：
    1. **阅后即焚**：可设下载 1 次 / 3 次后立即销毁（并发下载期间自动保护，待活跃流结束后删盘）；
    2. **定时自动过期**：默认 **30 分钟**过期（可选 10 分钟 ~ 24 小时）；
    3. **配额硬上限与自动淘汰**：默认单文件上限 **5GB**、总暂存上限 **10GB**，满载自动淘汰最旧文件；
    4. **重启自动清场**：默认启动即清空历史残留临时文件。
* **PairDrop 式雷达 + 房间隔离**：默认免登录直入局域网大厅，支持点击/拖拽定向发送、房间公共暂存栏、纯文本互传、`Ctrl+V` 粘贴截图/文本、随机或自定义房间码隔离。

---

## 生产机零源码部署（推荐 · 由 GitHub Actions 自动构建）

生产服务器无需拉取任何代码、无需安装 Go 或 Node.js，直接运行单条命令即可完成部署与升级（完整说明见 [docs/PRODUCTION_DEPLOY.md](docs/PRODUCTION_DEPLOY.md)）：

### 方式一：Docker 一条命令部署（GHCR 多架构镜像 `amd64/arm64`）

```bash
docker run -d --name drop --restart unless-stopped \
  -p 8090:8080 \
  -e DROP_PUBLIC_URL=http://<生产机IP>:8090 \
  -v drop_tmp:/data/tmp \
  ghcr.io/windtobeone/drop:latest
```

或仅下载单文件 [docker-compose.prod.yml](docker-compose.prod.yml) 管理，升级只需 `docker compose pull && docker compose up -d`。

### 方式二：物理机无 Docker 一条命令部署（GitHub Releases 单二进制 + systemd）

```bash
curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | \
  sudo DROP_PORT=8090 DROP_PUBLIC_URL=http://<生产机IP>:8090 sh
```

---

## 本地源码构建：Docker / Docker Compose

```bash
docker compose up -d --build
```

默认监听 `http://<宿主机IP>:8080`。如需让二维码直接显示宿主机局域网 IP，可在 `docker-compose.yml` 中取消 `DROP_PUBLIC_URL` 注释并填入例如 `http://192.168.1.100:8080`。

---

## 部署方式二：物理机单二进制部署

### 1. 构建单二进制（内嵌全部前端静态资源）

```bash
chmod +x scripts/build.sh
./scripts/build.sh
```

> 宿主机若未安装 Go，脚本会自动调用本地 Docker `golang:1.23-alpine` 完成静态编译，产物位于 `bin/drop`。也支持交叉编译，例如：`GOOS=linux GOARCH=arm64 ./scripts/build.sh`。

### 2. 直接运行

**纯 HTTP 模式（局域网即开即用）：**
```bash
./bin/drop -addr :8080
```

**内置 HTTPS 模式：**
```bash
./bin/drop -addr :8443 -tls-cert /path/to/cert.pem -tls-key /path/to/key.pem
```

**常用参数与环境变量：**

| 参数 Flag | 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `-addr` | `DROP_ADDR` | `:8080` | 监听地址 |
| `-data-dir` | `DROP_DATA_DIR` | `./data/tmp` | 临时文件目录 |
| `-max-file-size` | `DROP_MAX_FILE_SIZE` | `5GB` | 单文件大小上限（`0` 不限） |
| `-max-storage` | `DROP_MAX_STORAGE` | `10GB` | 临时暂存总容量上限 |
| `-default-ttl` | `DROP_DEFAULT_TTL` | `30m` | 默认过期自动清理时间 |
| `-max-ttl` | `DROP_MAX_TTL` | `24h` | 最大允许过期时间 |
| `-clean-on-start` | `DROP_CLEAN_ON_START` | `true` | 启动时自动清理遗留文件 |
| `-public-url` | `DROP_PUBLIC_URL` | `""` | 自定义扫码外部访问基准 URL |
| `-tls-cert` / `-tls-key` | `DROP_TLS_CERT` / `DROP_TLS_KEY` | `""` | 启用内置 HTTPS |

### 3. systemd 托管（可选）

将编译后的 `bin/drop` 拷贝至 `/opt/drop/drop`，参考 [deploy/drop.service](deploy/drop.service) 安装并启用即可：

```bash
sudo mkdir -p /opt/drop /var/tmp/drop
sudo cp bin/drop /opt/drop/drop
sudo cp deploy/drop.service /etc/systemd/system/drop.service
sudo systemctl daemon-reload
sudo systemctl enable --now drop
```

