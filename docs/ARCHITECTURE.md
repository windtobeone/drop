# Drop — 局域网双模式临时传输系统架构与 API 契约文档

> 版本：v1.0.0  
> 技术栈：Go 1.23+（单二进制 + `go:embed`） + React 18 / TypeScript / Vite / Tailwind CSS  
> 传输基础：纯 HTTP / HTTPS 流式传输 + WebSocket 实时事件（无 WebRTC 依赖，HTTP 与 HTTPS 行为 100% 一致）

---

## 1. 系统定位与核心设计原则

**Drop** 是一款轻量、免登录、开箱即用的局域网临时文件与文本互传服务，核心设计原则如下：

1. **借鉴 PairDrop 的极简直观体验**：打开网页即自动进入局域网大厅（`lobby`），通过雷达视图实时发现同房间在线设备，支持点击/拖拽定向发送；同时提供**房间公共暂存栏**（发完即走、扫码/短码领取、一传多）、**纯文本互传**与**临时房间码隔离**。
2. **HTTP / HTTPS 全环境无差异**：彻底放弃对安全上下文敏感的 WebRTC，所有文件均走标准 HTTP(S) 流式上传与浏览器原生下载，WebSocket 自动适配 `ws://` / `wss://`，剪贴板复制自动降级兼容 `http://192.168.x.x`，二维码纯前端离线生成。
3. **双模式传输合一**：
   - **临时暂存模式（`temp`）**：流式落盘至临时目录，支持异步取件、断点续传、二维码/短码领取，并通过**四重自动清理机制**保证不留垃圾。
   - **零落盘直通模式（`pipe`）**：双端在线点对点传输时，后端使用纯内存流管道（`io.Pipe`）实时桥接上传流与下载流，**宿主机 0 字节写盘**、内存占用恒定且依然享受浏览器原生下载。
4. **轻量零外部依赖**：无需 MySQL / Redis / SQLite，元数据全内存管理 + 临时文件目录自动清场；支持单二进制物理机部署与超轻量 Alpine Docker 镜像部署。

---

## 2. 系统总体架构

```mermaid
flowchart TB
    subgraph Clients["局域网终端（桌面 / 手机浏览器，HTTP 或 HTTPS）"]
        A["发送端浏览器"]
        B["接收端浏览器 / 扫码设备"]
    end

    subgraph Server["Drop 单二进制服务（Go）"]
        HTTP["HTTP/HTTPS Server & SPA 静态资源（go:embed）"]
        HUB["Hub 房间与在线设备中心（WebSocket）"]
        STORE["TempStore 临时暂存引擎 + 四重清理调度器"]
        PIPE["PipeManager 零落盘内存管道引擎（io.Pipe）"]
        LAN["LAN IP 自动探测"]
    end

    TMP[("宿主机临时目录 / tmpfs\n(上限 10GB, 默认 TTL 30m)")]

    A <-->|"ws:// 或 wss:// 信令/雷达/通知"| HUB
    B <-->|"ws:// 或 wss:// 信令/雷达/通知"| HUB
    A -->|"POST /api/files (流式上传)"| STORE
    STORE <-->|"流式读写 / TTL与配额删除"| TMP
    B -->|"GET /api/files/:id/download (Range下载)"| STORE
    A -->|"PUT /api/pipes/:id/upload"| PIPE
    PIPE -->|"纯内存管道直通 (0落盘)"| B
    HTTP --- HUB
    HTTP --- STORE
    HTTP --- PIPE
    HTTP --- LAN
```

---

## 3. 代码目录规范

```text
/root/drop
├── docs/
│   └── ARCHITECTURE.md          # 本架构与 API 契约文档
├── cmd/drop/main.go             # 入口：配置加载、信号优雅停机、HTTP/HTTPS 服务启动
├── internal/
│   ├── config/config.go         # 环境变量与 CLI 参数解析、默认值与校验
│   ├── hub/
│   │   ├── hub.go               # 房间、在线设备管理、WS 读写泵与心跳、单播/广播
│   │   └── naming.go            # 默认中文友好昵称生成 & UA 设备信息解析
│   ├── storage/
│   │   ├── store.go             # 临时暂存引擎（文件 + 内存文本）与四重自动清理
│   │   └── store_test.go
│   ├── pipe/
│   │   ├── manager.go           # 零落盘内存管道状态机与生命周期管理
│   │   └── manager_test.go
│   ├── server/
│   │   ├── server.go            # 路由注册、安全响应头、SPA 托管
│   │   ├── handlers.go          # REST & WS 处理器实现
│   │   ├── lan.go               # 局域网主物理网卡 IPv4 自动探测（过滤冗余容器网桥）
│   │   └── server_test.go       # 端到端集成测试
│   └── web/
│       ├── embed.go             # go:embed 嵌入前端 dist/
│       └── dist/                # 前端构建产物目录（仓库保留 .gitkeep，构建时填充）
├── web/                         # React + Vite + TypeScript + Tailwind 前端项目
├── deploy/drop.service          # 物理机 systemd 配置模板
├── docs/
│   ├── ARCHITECTURE.md          # 本架构与 API 契约文档
│   └── PRODUCTION_DEPLOY.md     # 生产机零源码部署与运维手册
├── .github/workflows/
│   └── release.yml              # GitHub Actions CI/CD：测试门禁 + GHCR 多架构镜像 + Releases 二进制
├── scripts/
│   ├── build.sh                 # 本地一键构建前端与静态 Go 单二进制脚本
│   └── install.sh               # 生产物理机零源码一键安装/升级/卸载脚本（systemd + SHA256）
├── Dockerfile                   # 多阶段构建极简容器镜像（含 OCI 仓库元标签与版本注入）
├── docker-compose.yml           # 本地源码构建编排
├── docker-compose.prod.yml      # 生产机零源码预构建镜像编排（直拉 GHCR）
└── README.md                    # 项目简介与快速部署指南
```

---

## 4. 配置项与默认值契约

所有配置同时支持 **环境变量** 与 **CLI Flag**（优先级：`CLI Flag > 环境变量 > 默认值`）。

| 配置项 | 环境变量 | CLI Flag | 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| 监听地址 | `DROP_ADDR` | `-addr` | `:8080` | 监听地址与端口 |
| TLS 证书 | `DROP_TLS_CERT` | `-tls-cert` | `""` | 与私钥同时提供则启用内置 HTTPS |
| TLS 私钥 | `DROP_TLS_KEY` | `-tls-key` | `""` | TLS 私钥路径 |
| 外部基准地址 | `DROP_PUBLIC_URL` | `-public-url` | `""` | 反代或固定域名场景覆写二维码基址 |
| 临时目录 | `DROP_DATA_DIR` | `-data-dir` | `./data/tmp` | 临时暂存文件目录（Docker 默认 `/data/tmp`） |
| 单文件上限 | `DROP_MAX_FILE_SIZE` | `-max-file-size` | `5GB` | 支持带单位字符串或字节数，`0` 为不限制 |
| 临时存储总上限 | `DROP_MAX_STORAGE` | `-max-storage` | `10GB` | 暂存文件总磁盘占用上限 |
| 默认过期时间 | `DROP_DEFAULT_TTL` | `-default-ttl` | `30m` | 默认 30 分钟后自动清理 |
| 最大过期时间 | `DROP_MAX_TTL` | `-max-ttl` | `24h` | 允许用户选择的最大 TTL |
| 清理巡检周期 | `DROP_CLEANUP_INTERVAL` | `-cleanup-interval` | `15s` | 后台定时清道夫周期 |
| 启动自动清场 | `DROP_CLEAN_ON_START` | `-clean-on-start` | `true` | 启动时自动清空临时目录历史残留 |
| 直通确认超时 | `DROP_PIPE_TIMEOUT` | `-pipe-timeout` | `60s` | 零落盘直通邀请等待接收超时 |

---

## 5. 核心状态机与存储清理契约

### 5.1 临时暂存引擎（`TempStore`）四重自动清理规则

1. **阅后即焚（Download Limit）**：
   - `maxDownloads = 0` 表示不限次数（仅受 TTL 约束）；
   - `maxDownloads >= 1` 表示当完整下载次数达到 `maxDownloads` 后立即从可见列表移除、向房间广播 `item_removed`，并待所有活跃下载流结束后物理删除磁盘文件。
   - **Range 下载防误判规则**：仅当响应为全量下载（无 `Range` 头）或 `Range` 覆盖到文件最后一个字节且写入完成时，才计入一次 `downloadCount`。
2. **短 TTL 自动过期**：
   - 每个条目记录 `expiresAt = createdAt + ttl`（默认 `30m`，客户端可传 `ttlSeconds`，后端钳制在 `[60s, maxTTL]`）；
   - 后台定时巡检（`cleanupInterval`）与每次下载/查询时惰性检查双保险，过期即销毁并广播 `item_removed`。
3. **总暂存容量硬上限（默认 `10GB`）与单文件上限（默认 `5GB`）**：
   - 上传入口通过流式 `MultipartReader` / 原始流 + `io.LimitReader` 严格限制单文件字节数，超限立即终止并返回 `413 Payload Too Large`，同时删除未完成临时文件；
   - 写入前先预检/动态扣减容量配额：若剩余空间不足，优先清理已过期文件；仍不足时，按 `createdAt` 从老到新自动淘汰未处于活跃下载中的旧暂存文件以腾出空间（并广播 `item_removed`）；若仍无法满足，返回 `507 Insufficient Storage`。
4. **启动自动清场与活跃下载保护**：
   - 服务启动时若 `CLEAN_ON_START=true`，安全校验目标目录非 `/` / `.` 后，仅清理 `DATA_DIR` 下 Drop 自身产生的 `f_*` 与 `*.part` 遗留临时文件（不误删目录内其他无关文件）；
   - 每个暂存文件维护 `activeDownloads` 引用计数，任何清理动作若发现 `activeDownloads > 0`，仅标记 `deleted = true` 对外不可见，待最后一个下载连接结束后立即 `os.Remove`，避免中断正在进行的下载。

### 5.2 零落盘内存管道直通状态机（`PipeManager`）

```mermaid
stateDiagram-v2
    [*] --> waiting_accept: POST /api/pipes (发送端发起邀请)
    waiting_accept --> rejected: POST /api/pipes/:id/reject (接收端拒绝)
    waiting_accept --> cancelled: POST /api/pipes/:id/cancel 或断线/超时
    waiting_accept --> waiting_upload: GET /api/pipes/:id/download (接收端建立下载响应流)
    waiting_upload --> streaming: PUT /api/pipes/:id/upload (发送端接通上传流)
    waiting_upload --> cancelled: 上传等待超时(30s)或任一方断开
    streaming --> completed: 数据完整经 io.Pipe 透传至 EOF
    streaming --> failed: 任一方中断/取消/读写错误
    rejected --> [*]
    cancelled --> [*]
    completed --> [*]
    failed --> [*]
```

**关键防死锁、移动端兼容（方案 A）与零落盘保证**：
- 接收端在收到 WS 事件 `pipe_offer` 后，点击接受即发起 `GET /api/pipes/{id}/download?token=<downloadToken>`；
- **非消费型 `HEAD` 探测保护**：服务端单独注册 `HEAD /api/pipes/{id}/download`，通过 `PipeManager.PeekOffer` 校验令牌与会话状态后仅返回 `Content-Type`、`Content-Disposition`、`Content-Length` 等元数据响应头，**绝不消耗或提前启动一次性 `io.Pipe`**；
- **移动端直通下载方案 A（页面内 `fetch` 流式接收 + 多文件批量勾选一键收 + 大文件自动阅后即焚兜底）**：
  - 接收端对 `≤ 200 MiB` 文件（及移动端接收场景）采用页面内 `fetch()` + `ReadableStream` 分块拉流，彻底规避移动端浏览器（夸克/Chrome Android/系统下载器）在隐藏 `<iframe>` 下载时因交接给外部 `DownloadManager` 发起二次 `GET` 导致一次性管道被提前消费、手机卡 `0%` 的问题；拉流完成后由本地 `Blob URL` 触发 `<a download>` 保存，并在完成弹窗保留一键「重新保存文件」入口直至弹窗关闭；
  - **多文件批量一键接收、零干扰先拉后存与自动续期**：当同一发送方发来 ≥ 2 个直通文件时，接收端自动合并为单个批量勾选弹窗（默认全选，未勾选文件自动拒绝）；移动端默认主按钮为「打包下载所选（ZIP）」（纯前端零压缩 ZIP Store + CRC-32 + UTF-8 文件名 + 严格 ZIP32 边界校验，内存打包设安全上限：移动端 `200 MiB`、桌面端 `512 MiB`，超限时禁用打包并引导逐个原文件接收），桌面端默认主按钮为「接收所选文件」（**先通过 `fetch` 将全部所选文件流式拉取到本地 `Blob`，拉流阶段不触发任何 `<a download>` 以杜绝浏览器下载弹窗或安全检查打断后续直通连接；全部拉流完成后再以 `350ms` 安全间隔依次触发保存并保留每行手动「保存」兜底**），旁配「打包 ZIP 下载」；所有前端 `blob:` 下载链接强制固定 `Content-Type: application/octet-stream`（绝不复用不可信的 `offer.mimeType`）以杜绝同源 HTML/SVG XSS；后端在任一文件进入 `ServeDownload` 时自动刷新同收发双方其余待接收队列的 `acceptTimer`，并在 `ServeDownload` / `ServeUpload` 正常返回前同步等待监听协程退出并清零连接 deadline，确保 HTTP/1.1 Keep-Alive 连续传输零污染；
  - 桌面端接收 `> 200 MiB` 超大文件时仍使用浏览器原生下载（`<a download>`），保持浏览器恒定低内存直写磁盘；
  - 发送端处于零落盘直通模式且向 `mobile` / `tablet` 设备发送 `> 200 MiB` 文件时，自动将对应移动目标切换为**定向阅后即焚暂存**（`maxDownloads = 选中移动设备数`，严格仅收发双方可见），兼顾移动系统下载器 `HEAD`/`Range` 断点续传与下载即删盘；
- 后端收到 `GET` 下载请求后，再通过 WS 向发送端下发 `pipe_ready`（附带 `uploadUrl`）；
- 发送端收到 `pipe_ready` 后立即 `PUT /api/pipes/{id}/upload?token=<uploadToken>` 推流；
- 后端仅分配固定 256KB 内存缓冲配合 `io.Pipe`，**0 字节写入磁盘**；双方任意一端断开（`r.Context().Done()`）或接收端触发 `AbortController` 取消都会立刻关闭管道并通知另一端清理状态。

---

## 6. 数据模型契约（JSON）

### 6.1 `ServerConfigInfo`（`GET /api/info`）
```json
{
  "version": "1.0.0",
  "defaultRoom": "lobby",
  "maxFileSize": 5368709120,
  "maxStorage": 10737418240,
  "usedStorage": 1048576,
  "defaultTtlSeconds": 1800,
  "maxTtlSeconds": 86400,
  "pipeTimeoutSeconds": 60,
  "lanUrls": ["http://192.168.1.10:8080"],
  "publicUrl": ""
}
```

### 6.2 `PeerInfo`
```json
{
  "id": "p_a1b2c3d4e5f6",
  "displayName": "银色海豚",
  "deviceType": "desktop",
  "deviceLabel": "Chrome · macOS",
  "room": "lobby",
  "joinedAt": "2026-12-31T01:55:00Z"
}
```
- `deviceType` 枚举：`"desktop" | "mobile" | "tablet"`

### 6.3 `TempItem`（暂存文件 / 文本）
```json
{
  "id": "f_9f8e7d6c5b4a321098765432",
  "code": "K7M3P9",
  "room": "lobby",
  "visibility": "public",
  "kind": "file",
  "name": "demo.zip",
  "mimeType": "application/zip",
  "size": 20485760,
  "textContent": "",
  "senderId": "p_a1b2c3d4e5f6",
  "senderName": "银色海豚",
  "targetPeerId": "",
  "targetPeerIds": [],
  "targetPeerNames": [],
  "createdAt": "2026-12-31T01:55:00Z",
  "expiresAt": "2026-12-31T02:25:00Z",
  "maxDownloads": 0,
  "downloadCount": 0,
  "downloadUrl": "/api/files/f_9f8e7d6c5b4a321098765432/download",
  "deleteToken": "仅在创建响应 201 中返回给发件人，不对外广播"
}
```
- `kind` 枚举：`"file" | "text"`
- `visibility` 枚举：`"public" | "code" | "targeted"`
  - `"public"`：房间公共暂存项，当前房间所有在线设备在「房间暂存栏」实时可见；
  - `"code"`（**凭码私密取件**）：不向房间其他设备广播或展示，列表仅发送者本机可见；其他设备必须输入 4–8 位取件码（`GET /api/codes/{code}`，默认随机 6 位，支持发件人自定义 4–8 位字母/数字口令）或扫描专属下载二维码方可获取；
  - `"targeted"`（**精准定向与多选群发**）：指定 1 个或多个目标设备（`targetPeerIds` 非空）时，**服务端仅保存 1 份文件/文本**，严格仅对 `senderId` 及 `targetPeerIds` 列表中的目标设备可见与推送 WS 事件，同一房间内未选中的其他设备完全不可见；`targetPeerId` 在单目标场景同步填入首个目标 ID 以保持向后兼容。
- 当 `kind == "text"` 时，`textContent` 包含纯文本内容，`downloadUrl` 为空字符串。
- **销毁权限契约（仅发送者可销毁）**：服务端为每条暂存记录生成私有 256-bit `deleteToken`，仅在创建接口 `201 Created` 响应体中返回给发送端（严禁出现在房间列表、取件查询或 WebSocket 广播中）。`DELETE /api/files/{id}` 必须校验有效 `deleteToken`（Header `X-Delete-Token` 或 Query `token`）或经 `X-Peer-Token` 验签通过且匹配的 `senderId`，未认证或非发送者一律返回 `403 Forbidden`。

### 6.4 `PipeOffer`（直通会话）
```json
{
  "id": "pipe_1234567890abcdef",
  "room": "lobby",
  "senderId": "p_sender",
  "senderName": "银色海豚",
  "targetPeerId": "p_target",
  "targetPeerName": "珊瑚狐狸",
  "fileName": "ubuntu.iso",
  "fileSize": 4294967296,
  "mimeType": "application/octet-stream",
  "status": "waiting_accept",
  "createdAt": "2026-12-31T01:55:00Z",
  "expiresAt": "2026-12-31T01:56:00Z"
}
```

### 6.5 标准错误响应格式
```json
{
  "error": {
    "code": "FILE_TOO_LARGE",
    "message": "文件超过单文件大小上限 (5 GB)"
  }
}
```

---

## 7. REST API 契约

所有 API 均使用相对路径，自动兼容 HTTP 与 HTTPS。

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/health` | 健康检查，返回 `{"status":"ok"}` |
| `GET` | `/api/info` | 获取服务配置、配额使用量与本机局域网访问 URL 列表 |
| `GET` | `/api/rooms/{room}/items?peerId={peerId}` | 获取当前房间对 `peerId` 可见的全部有效暂存文件与文本，返回 `{"items": TempItem[]}`（按时间倒序）。仅当请求头 `X-Peer-Token` 通过服务端验签时才返回该 `peerId` 的定向/私密条目，否则仅返回房间公开条目 |
| `POST` | `/api/files` | 流式上传暂存文件。支持 `multipart/form-data`（字段 `file`）与原始二进制流（`fileName` 放 Query 或 `X-File-Name` 头），元数据通过 Query 参数 `room`, `senderId`, `senderName`, `visibility`（`public`\|`code`）, `code`（可选 4–8 位自定义字母数字取件码）, `targetPeerId`, `targetPeerIds`（逗号分隔多目标 ID）, `ttlSeconds`, `maxDownloads` 传递以保证零缓冲流式读盘；携带 `senderId` 时须附带匹配的 `X-Peer-Token` 请求头，返回 `201 Created` + `TempItem`（含仅发件人可见的 `deleteToken`） |
| `GET` / `HEAD` | `/api/files/{id}/download` | 浏览器原生下载暂存文件（支持 `Range` 断点续传、安全响应头；`GET` 完整下载触发计数与阅后即焚） |
| `DELETE` | `/api/files/{id}?room={room}&peerId={peerId}` | 主动销毁指定暂存文件或文本（**仅发送者可操作**，通过 `X-Delete-Token` 头 / `token` 参数或经 `X-Peer-Token` 验签的 `peerId` 鉴权，越权返回 `403`），返回 `{"deleted":true,"id":"..."}` 并通知有权限的客户端 `item_removed` |
| `POST` | `/api/texts` | 发送纯文本至房间公共暂存、凭码私密取件或精准定向群发（`Content-Type: application/json`，携带 `senderId` 时须带 `X-Peer-Token`），JSON body `{room, senderId, senderName, visibility, code, targetPeerId, targetPeerIds, content, ttlSeconds}`，返回 `201 Created` + `TempItem`（含 `deleteToken`） |
| `GET` | `/api/codes/{code}` | 根据 4–8 位取件码查询有效 `TempItem` 元数据（支持领取私密/跨房间暂存内容） |
| `GET` / `HEAD` | `/api/codes/{code}/download` | 根据取件码直接触发文件下载（用于手机扫码直下） |
| `POST` | `/api/pipes` | 发起零落盘内存管道直通邀请（`Content-Type: application/json`，须带匹配 `senderId` 的 `X-Peer-Token`），JSON body `{room, senderId, senderName, targetPeerId, fileName, fileSize, mimeType}`，返回 `201 Created` + `{"pipe": PipeOffer, "uploadToken": "..."}` |
| `POST` | `/api/pipes/{id}/reject` | 接收端拒绝直通邀请（`Content-Type: application/json`，须带匹配 `peerId` 的 `X-Peer-Token`），JSON body `{peerId}`，返回 `{"status":"rejected"}` |
| `POST` | `/api/pipes/{id}/cancel` | 发送端或接收端取消直通会话（`Content-Type: application/json`，须带匹配 `peerId` 的 `X-Peer-Token`），JSON body `{peerId}`，返回 `{"status":"cancelled"}` |
| `HEAD` | `/api/pipes/{id}/download?token={downloadToken}` | 非消费型元数据探测（`PeekOffer`），仅校验令牌与状态并返回 `Content-Length`/`Content-Disposition` 响应头，不消耗管道亦不触发 `pipe_ready` |
| `GET` | `/api/pipes/{id}/download?token={downloadToken}` | 接收端发起下载流（`≤ 200 MiB` 由页面内 `fetch` 流式接收，桌面端 `> 200 MiB` 走浏览器原生下载），挂载成功后服务端向发送端下发 `pipe_ready` |
| `PUT` | `/api/pipes/{id}/upload?token={uploadToken}` | 发送端流式推送文件体，经 `io.Pipe` 实时透传给接收端下载流，完成后返回 `{"status":"completed","bytesTransferred":number}` |

---

## 8. WebSocket 实时协议契约

连接地址：`/api/ws?room={room}&name={displayName}&deviceType={deviceType}&peerId={preferredPeerId}&peerToken={peerToken}`  
协议自适应：前端在 `https:` 下使用 `wss://`，在 `http:` 下使用 `ws://`。  
安全与连接稳定性保障：
- **同源校验（防 CSWSH）**：服务端校验 WebSocket 握手 `Origin` 头（允许非浏览器空 `Origin`；存在 `Origin` 时其主机必须匹配当前请求 `Host` 或 `DROP_PUBLIC_URL` 主机）；
- **会话密钥 `peerToken` 与防劫持断线复用**：服务端在 `welcome` 帧中向当前连接单独下发 256-bit 随机 `peerToken`（前端存于标签页 `sessionStorage`，严禁对外广播）；断线后 5 分钟内重连仅在同时提供匹配的 `peerId` 与 `peerToken` 时复用原 `peerId`，防止他人劫持在线设备身份；
- 前端监听 `document.visibilitychange` 与 `window.online`，从后台切回前台时立即检测并快速重连；发送直通文件前自动等待 WS 就绪并在命中 `SENDER_OFFLINE` 时自动重连重试 1 次，同时透传真实后端错误信息。

所有消息均为统一信封 JSON：
```json
{
  "type": "<event_type>",
  "payload": {}
}
```

### 8.1 客户端 -> 服务端消息

| `type` | `payload` | 说明 |
| :--- | :--- | :--- |
| `rename` | `{"displayName": "我的 MacBook"}` | 修改当前设备显示昵称，服务端同步更新该 `peerId` 仍在有效期内的暂存条目 `senderName` / `targetPeerNames` 并广播 `peer_updated` |
| `ping` | `{}` | 应用层心跳保活（服务端同时支持 RFC6455 Ping/Pong） |

### 8.2 服务端 -> 客户端消息

| `type` | `payload` | 说明 |
| :--- | :--- | :--- |
| `welcome` | `{"self": PeerInfo, "peerToken": string, "peers": PeerInfo[], "items": TempItem[], "storage": {"used": number, "max": number}}` | 连接建立后的全量初始快照（含仅归属当前连接的私有 `peerToken`） |
| `peer_joined` | `PeerInfo` | 有新设备加入当前房间 |
| `peer_left` | `{"id": string}` | 有设备离开当前房间 |
| `peer_updated` | `PeerInfo` | 有设备更新昵称（前端同步刷新在线雷达、房间暂存栏及弹窗中对应设备的显示名称） |
| `item_added` | `TempItem` | 房间新增公共暂存项，或收到定向投递的文件/文本 |
| `item_updated` | `TempItem` | 暂存项下载计数更新 |
| `item_removed` | `{"id": string, "reason": "expired" \| "burned" \| "deleted" \| "evicted"}` | 暂存项已被清理或销毁 |
| `storage_updated` | `{"used": number, "max": number}` | 临时存储占用实时变化 |
| `pipe_offer` | `{"pipe": PipeOffer, "downloadToken": string, "downloadUrl": string}` | 仅推送给接收端：收到零落盘直通邀请 |
| `pipe_ready` | `{"id": string, "uploadUrl": string}` | 仅推送给发送端：接收端下载流已就绪，请立即开始 `PUT` 推流 |
| `pipe_progress` | `{"id": string, "bytesTransferred": number, "totalBytes": number}` | 节流推送给收发双方（约每 250ms） |
| `pipe_completed` | `{"id": string, "bytesTransferred": number}` | 直通流完整结束 |
| `pipe_rejected` | `{"id": string, "reason": string}` | 接收端拒绝邀请 |
| `pipe_closed` | `{"id": string, "status": "cancelled" \| "failed", "reason": string}` | 任一方取消、超时或断流 |
| `pong` | `{}` | 心跳响应 |

---

## 9. 前端视觉与交互规范（Web Admin HIG 方案 B 适配）

前端基于 **Tailwind CSS + Web Admin HIG 标准样式基线**（对应 `web-admin-hig` 第三方组件库适配规范 **方案 B**）实现统一的苹果高通透企业蓝视觉与零抖动交互体验：

1. **Design Tokens 与三层表面纪律**：
   - 项目在 `web/tokens/` 目录统一内嵌官方 `hig-tokens.css`、`hig-base.css`、`hig-components.css` 与 `hig-tailwind.preset.js`，并在 `web/tailwind.config.js` 中挂载 `higPreset`。
   - **0 硬编码色值**：源码中禁止任何 `#hex` / `rgb()` / `rgba()` 以及 Tailwind 默认任意色阶（`slate-*`、`blue-*` 等），全部使用 `--hig-*` 语义 Token（主色 `#2B7DE9` / Dark `#66AEFF`）。
   - **三层表面与统一视觉栅格（方案 B）**：画布 `bg-bg-canvas`（`#F5F5F7` / Dark `#0B0C0E`）、主卡片 `.hig-card`（`bg-bg-surface`，`12px` 圆角）、内嵌子块 `.hig-card-subtle`（`bg-bg-subtle`，`8px` 圆角，禁止白卡套白卡）；毛玻璃 `.hig-glass` 仅用于顶栏、悬浮进度条与 Toast。顶栏采用视口级固定定位（`.drop-fixed-header`：`position: fixed; top: 0; left: 0; right: 0; padding: 0; transform: translateZ(0)`）配合壳层顶部 `padding-top: var(--hig-header-height)`，内层 `.drop-header-inner` 与 `.hig-main` 共用完全一致的 `max-width: 1440px` + `padding-inline: 24px`（移动端 `16px`）容器栅格，保证顶栏左右边线与双栏主卡片 `0px` 对齐；桌面端顶栏采用 `1fr auto 1fr` 单行三栏布局（左侧 `Logo + Drop + 在线状态`，正中严格居中的房间切换器，右侧 `扫码互联 + 主题切换`），将暂存容量配额移入右侧「房间暂存栏」头部；左栏 `PeerRadar` 启用 `flex-1` 与右栏底边严格齐平，并将模式提示条与「多选设备 / 全选设备」操作栏职责分离；右栏实行“右上专注投放（单层 `.hig-tabs-segmented` + 顶部 `.hig-switch` 凭码私密开关 + 顶部标签零 CLS 自定义取件码表单）、右下专注取件与暂存（头部容量配额 + 取件码查找栏 + 房间暂存列表）”的信息分区。雷达波纹动画容器启用 `contain: layout paint` 隔离高频重绘边界。
   - **主题切换**：同步维护 `:root[data-theme="light"|"dark"]` 与 `.dark` 类，自动激活 `color-scheme` 与 `--hig-select-chevron` 矢量箭头适配。
2. **现代舒适型控件、排版与数字对齐**：
   - 按钮、输入框、下拉框统一使用 `.hig-btn` / `.hig-input` / `.hig-select` / `.hig-textarea`，严格锁定 `sm: 30px` / `md: 36px` / `lg: 42px` 三档等高；分段切换统一使用 `.hig-tabs-segmented`；非交互状态标签统一使用 `.hig-badge`。
   - 字体严格使用 HIG 西文优先系统字体栈与 6 档标准字号角色；容量、速率、进度百分比、倒计时、计数统一启用 `.hig-tabular-nums`。
3. **全局左对齐、动词+宾语微文案与 Plan B 破坏性弹窗**：
   - 所有表单、普通 Modal 底栏及卡片操作区按钮统一左对齐，顺序为 `[主操作 Primary] [次要/取消 Secondary]`，同视觉分组最多 1 个 `Primary` 按钮；所有按钮文案采用“动词 + 宾语”（严禁“确定/确认/提交/OK”）。
   - 销毁暂存文件/文本等不可逆高危操作必须通过 Plan B 确认弹窗（`data-variant="alert-destructive"`）：底部左对齐且顺序反转为 `[取消 (secondary)] [确认销毁 (destructive)]`，打开时初始焦点强制锁定在 `[取消]`，点击遮罩不自动关闭。
4. **弹窗滚动锁、焦点陷阱、零 CLS 表单与单例 Toast**：
   - 统一封装 `HigDialog`：严禁修改 `html`/`body` 的 `overflow: hidden`（保护 Sticky Header 零位移），采用 `.hig-dialog-body` `overscroll-behavior: contain` + 事件级 `wheel`/`touchmove` 拦截 + `Tab`/`Shift+Tab` 焦点陷阱 + 关闭归还焦点；初始聚焦逻辑严格仅在 `open` 切换时执行一次（绝不因父组件输入重渲染抢回焦点），且未显式指定 `initialFocusRef` 时优先聚焦 `.hig-dialog-body` 首个可交互控件而非右上角关闭按钮。
   - 表单字段统一顶部 `.hig-label` + 固定 `20px` 高度 `.hig-field-msg` 占位槽（Hint/Error 原地切换，`onBlur` 首报 + `onChange` 实时消错），报错零跳动。
   - Toast 严格执行**静默优先（Silent-by-Default）与全局单例原地顶替**（`.hig-toast-region` + `.hig-toast` + `data-updating`，最多 1 条、3000ms 自动消隐）：顶部 Toast 仅用于需要用户注意的**异常/失败告警**（如取件码无效、重码冲突、文件超限、网络断连、无权限销毁、剪贴板受限）；所有常规成功、改名、列表增删、直通进度完成与复制成功均**不弹顶部 Toast**（复制类操作统一在按钮原地短暂切换为 `✓ 已复制`）。
   - 所有纯图标按钮接入即时深色胶囊 `HigTooltip`（`[data-tooltip]` + `aria-label`，视口定位防裁剪）。
   - **房间暂存双可见模式（方案 A）与发送者专属销毁**：右侧投放区支持切换「房间公开共享」与「凭码私密取件」（可选填 4–8 位自定义口令，留空自动生成 6 位防混淆短码）；私密投放成功后自动弹出取件码凭证弹窗（支持一键复制取件码与查看直下二维码），且其他设备列表完全不可见；房间暂存栏仅对发送者本人渲染「销毁条目」按钮（前端持久化 `deleteToken` 并配合后端强鉴权），支持内容筛选并严格区分“初始无数据空状态”与“筛选无结果空状态（含一键清空筛选条件）”。
   - **在线设备雷达多选精准群发、双模式多文件与移动端响应式适配（方案 A）**：
     - 文件选择器在**零落盘直通与临时暂存双模式下均默认开启多选（`multiple`）**：暂存模式下多文件并发流式上传（1 份存储仅所选设备可见）；直通模式下支持多文件批量直通（接收端将同一发送方的多个文件合并为 1 个带复选框的批量接收弹窗，移动端默认一键打包 ZIP 保存、桌面端默认一键逐个保存原文件，双方均同时提供另一种模式切换），且当发送 `> 200 MiB` 文件至 `mobile`/`tablet` 设备时自动分流至定向阅后即焚暂存；**移动端选文件双入口分流**：在手机/平板端同时提供「选择相册 / 视频」（`accept="image/*,video/*"`，直达 Android 原生 Photo Picker / iOS 照片图库）与「选择所有文件」（不限类型，用于文档/压缩包/APK），桌面端保持点击卡片/投放区一键直开原生文件选择框；发送完成提示明确展示实传字节数与“服务器不存盘”说明（如 `对方已完整接收（共 12.4 KB · 服务器不存盘）`），避免技术术语歧义。
     - 支持在雷达区按住鼠标左键直接拉框圈选多台设备（支持 `Shift`/`Ctrl`/`Cmd` 累加）；设备卡片左上角提供扩大热区（`36×36px`，触屏 `44×44px`）的 `.hig-checkbox` 复选框；顶栏提供「多选设备 / 退出多选」与「全选设备 / 取消全选」（开启多选态、已选 ≥ 1 台或按住 `Ctrl`/`Cmd` 点卡片时点击卡片任意位置均为切换勾选，非多选态保留 1 对 1 秒发与外部拖拽发送）。
     - **移动端布局防截断、防折行与悬浮进度聚合自清理**：顶栏在线人数 `.hig-badge` 强制 `white-space: nowrap; flex-shrink: 0` 并在窄屏紧凑排布（`< 640px` 显示 `N 在线`、`≥ 640px` 显示 `N 台在线`），杜绝纵排折行与品牌标题重叠；底部多选操作条（`.hig-floating-bar.hig-glass.drop-floating-bar`）使用独立居中共存动画（严禁叠加会覆写 `translateX(-50%)` 的通用 `animate-float-in`），桌面端严格水平居中，移动端（`< 640px`）自动切换为全宽底栏（`left: 12px; right: 12px`）与两列等宽主次操作按钮，彻底消除右偏裁剪；直通发送/暂存上传进度 Dock 在多任务（≥ 2 项）时自动聚合为单个可折叠紧凑面板并限制移动端高度避免遮挡设备雷达，已完成的直通发件任务 4 秒后自动消隐（拒绝/取消 6 秒后自动消隐，鼠标悬停暂停计时，失败任务保留并支持一键清空已结束项）。

---

## 10. 安全与边界防护设计

1. **防路径穿越与文件名净化**：服务端永远以内部随机 ID 命名磁盘文件，不直接使用用户上传文件名作为路径；响应头 `Content-Disposition` 严格过滤控制字符、换行符与路径分隔符，并提供 RFC 5987 `filename*=UTF-8''...` 编码支持中文文件名。
2. **安全下载头、HTTP 防护头与静态资产托管**：
   - 所有 HTTP 响应统一注入 `X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`、`X-Frame-Options: DENY` 与严格兼容 SPA 的 `Content-Security-Policy`（无外部 CDN），内置 TLS 下条件注入 `Strict-Transport-Security`；
   - 所有下载接口强制设置 `Content-Type: application/octet-stream`、`Content-Disposition: attachment`、`Cache-Control: no-store`，防止内网 HTML/SVG XSS 执行；阅后即焚文件禁用多段 HTTP Range 绕过计数；
   - 内嵌 SPA 静态资源启动时预计算 SHA-256 `ETag`，完整支持 `If-None-Match` → `304 Not Modified`；SPA 兜底对 `/api`、点前缀敏感路径（`/.env`、`/.git/*`、`/.gitkeep`）、缺失 `/assets/*` 及未知静态扩展名直接返回 `404`。
3. **配额、限流与连接资源防护**：
   - 临时文件上传支持并发配额实时分块预扣（`inFlightBytes`）与并发槽位限制（上限 16 路并发上传、全局最多 2,000 个有效文件），防并发写穿总配额与 0 字节文件刷爆 inode；
   - 全局纯文本内存上限 `64 MiB` / `1,000` 条跨房间淘汰；Multipart 上传启用 `http.MaxBytesReader` 并限制非文件字段数（≤ 32 段 / 64 KiB）；
   - WebSocket 连接上限（全局 500、单 IP 32）与 `rename` 频率限制；直通管道会话上限（全局 256、单发件人等待 ≤ 32）；取件码查询/下载与冲突检测接口按 IP 令牌桶限流（防 4 位自定义码暴力枚举）；
   - 借助 `http.ResponseController` 对小 JSON 请求设置读超时、对上传与直通流设置按块刷新的空闲超时并在取消时立刻打断阻塞 I/O。
4. **会话与直通令牌隔离 + 防跨站劫持**：
   - 每个 WebSocket 连接在加入房间广播集合前先严格将 `welcome` 压入发送队列首帧，并签发独立 256-bit `peerToken`（通过 `X-Peer-Token` 鉴权私密列表、直通发起/取消/拒绝、发件身份声明与断线复用）；每个直通会话生成独立 256-bit 随机 `uploadToken` 与 `downloadToken`（常量时间比对），分别仅下发给发送端和接收端；
   - WebSocket 握手与状态变更 REST 请求强制 `Origin` 同源校验（支持 `DROP_PUBLIC_URL` 域名），JSON 写接口强制校验 `Content-Type: application/json`，阻断 CSWSH 与跨站伪造写请求；当配置 `DROP_PUBLIC_URL` 或仅绑定回环地址时，`/api/info` 不暴露宿主机内部多网卡 IP。
5. **纯文本防 XSS 与前端容错**：前端纯文本卡片全部按纯文本节点渲染，URL 自动提取剥离尾随标点且仅允许 `http://` 与 `https://` 协议并附带 `rel="noopener noreferrer"`；应用顶层接入 React `ErrorBoundary` 与安全 `localStorage`/`sessionStorage` 封装，保障隐私模式/配额满不白屏。
6. **两阶段优雅关闭**：捕获 `SIGINT`/`SIGTERM` 后，第一阶段先断开活跃直通管道与 WebSocket 连接并取消基础上下文，第二阶段执行 `httpSrv.Shutdown` 等待在途 HTTP 请求收尾（超时强制 `Close`），第三阶段再清理临时存储，杜绝停机瞬间残留孤儿文件。

---

## 11. 部署与 CI/CD 契约（方案 C：零源码双交付）

通过 `.github/workflows/release.yml` 借助 GitHub Actions 自动完成测试门禁（Go `go vet` / `go test -race` + 前端 `tsc --noEmit` / `vite build`）并自动产出两类零源码部署制品（无需配置额外 Secret，复用内置 `GITHUB_TOKEN`）：

### 11.1 GitHub Actions 自动构建与制品
- **GHCR 多架构容器镜像**（`ghcr.io/windtobeone/drop`）：支持 `linux/amd64` 与 `linux/arm64`；仅在 `main` 分支或正式 `vX.Y.Z` Tag 时更新 `:latest`（预发布 Tag 如 `v1.0.0-rc.1` 绝不覆写 `:latest`），同时附带 `:sha-<短哈希>` 与 `:vX.Y.Z` / `:X.Y.Z` / `:X.Y` 标签。`Dockerfile` 内置 `org.opencontainers.image.source` OCI 标签并支持 `BUILD_VERSION` 注入 `drop/internal/config.Version`。
- **GitHub Releases 静态单二进制**：推送 `main` 发布至独立滚动预发布标签 `edge`（`--prerelease`，不干扰稳定版 `/releases/latest` 指针），推送 `v*` Tag 创建不可变版本 Release（含 `-` 的预发布 Tag 自动加 `--prerelease`），随附 `drop-linux-amd64`、`drop-linux-arm64` 与 `SHA256SUMS`。`scripts/install.sh` 支持 `DROP_VERSION=latest`（优先拉最新稳定 SemVer，无稳定版时自动回退 `edge`）、`edge`（紧跟 `main`）或指定 `vX.Y.Z`。

### 11.2 生产机零源码部署（完整运维手册见 `docs/PRODUCTION_DEPLOY.md`）
- **Docker 生产部署**：无需拉取源码，使用 `docker run` 一条命令或单文件 `docker-compose.prod.yml` 直拉 `ghcr.io/windtobeone/drop:latest` 启动；后续升级只需 `docker pull` / `docker compose pull && docker compose up -d`。
- **物理机单二进制部署**：生产机无需源码与 Docker，直接运行 `curl -fsSL https://raw.githubusercontent.com/windtobeone/drop/main/scripts/install.sh | sudo DROP_PORT=8090 DROP_PUBLIC_URL=http://<生产机IP>:8090 sh`，自动识别架构、从 GitHub Releases 下载并校验 `SHA256SUMS`、配置 `/etc/drop/drop.env` 与 `systemd` 开机自启（重复执行即可原地升级并保留原配置）。
- **本地源码构建**：仍保留 `scripts/build.sh` 与 `docker-compose.yml` 供本地开发调试使用。

