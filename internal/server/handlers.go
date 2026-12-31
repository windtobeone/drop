package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"drop/internal/config"
	"drop/internal/hub"
	"drop/internal/pipe"
	"drop/internal/storage"

	"github.com/gorilla/websocket"
)

func (s *Server) isAllowedOrigin(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		return true
	}
	originURL, err := url.Parse(origin)
	if err != nil || originURL.Host == "" {
		return false
	}
	if strings.EqualFold(originURL.Host, r.Host) {
		return true
	}
	if s.cfg.PublicURL != "" {
		if pubURL, err := url.Parse(s.cfg.PublicURL); err == nil && pubURL.Host != "" {
			if strings.EqualFold(originURL.Host, pubURL.Host) {
				return true
			}
		}
	}
	return false
}

func (s *Server) peerTokenFromRequest(r *http.Request) string {
	return strings.TrimSpace(r.Header.Get("X-Peer-Token"))
}

func (s *Server) verifyPeerAuth(r *http.Request, peerID string) bool {
	return s.hub.VerifyPeerToken(peerID, s.peerTokenFromRequest(r))
}

func requireJSONContentType(w http.ResponseWriter, r *http.Request) bool {
	ct := strings.TrimSpace(r.Header.Get("Content-Type"))
	mediaType, _, err := mime.ParseMediaType(ct)
	if err != nil || !strings.EqualFold(mediaType, "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "UNSUPPORTED_MEDIA_TYPE", "请求头 Content-Type 必须为 application/json")
		return false
	}
	return true
}

func setBodyReadDeadline(w http.ResponseWriter, d time.Duration) {
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(d))
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleInfo(w http.ResponseWriter, _ *http.Request) {
	used, max := s.store.StorageUsage()
	writeJSON(w, http.StatusOK, map[string]any{
		"version":            config.Version,
		"defaultRoom":        config.DefaultRoom,
		"maxFileSize":        s.cfg.MaxFileSize,
		"maxStorage":         max,
		"usedStorage":        used,
		"defaultTtlSeconds":  int(s.cfg.DefaultTTL.Seconds()),
		"maxTtlSeconds":      int(s.cfg.MaxTTL.Seconds()),
		"pipeTimeoutSeconds": int(s.cfg.PipeTimeout.Seconds()),
		"lanUrls":            DetectLANURLs(s.cfg.Addr, s.cfg.HasTLS(), s.cfg.PublicURL),
		"publicUrl":          s.cfg.PublicURL,
	})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	clientIP := clientIPFromRequest(r)
	if !s.hub.CanAccept(clientIP) {
		writeError(w, http.StatusServiceUnavailable, "TOO_MANY_CONNECTIONS", "当前在线连接数已达上限，请稍后再试")
		return
	}

	upgrader := websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		CheckOrigin:     s.isAllowedOrigin,
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	q := r.URL.Query()
	room := hub.NormalizeRoom(q.Get("room"))
	name := q.Get("name")
	deviceType := q.Get("deviceType")
	preferredPeerID := q.Get("peerId")
	preferredPeerToken := q.Get("peerToken")

	client, _, regErr := s.hub.Register(
		conn,
		room,
		name,
		deviceType,
		r.UserAgent(),
		preferredPeerID,
		preferredPeerToken,
		clientIP,
		func(self hub.PeerInfo, peerToken string, peers []hub.PeerInfo) any {
			items := s.store.ListVisible(room, self.ID)
			used, max := s.store.StorageUsage()
			return map[string]any{
				"self":      self,
				"peerToken": peerToken,
				"peers":     peers,
				"items":     items,
				"storage": map[string]int64{
					"used": used,
					"max":  max,
				},
			}
		},
	)
	if regErr != nil {
		_ = conn.Close()
		return
	}
	s.hub.StartClient(client)
}

func (s *Server) handleListRoomItems(w http.ResponseWriter, r *http.Request) {
	room := hub.NormalizeRoom(r.PathValue("room"))
	requestedPeerID := strings.TrimSpace(r.URL.Query().Get("peerId"))
	verifiedPeerID := ""
	if requestedPeerID != "" && s.verifyPeerAuth(r, requestedPeerID) {
		verifiedPeerID = requestedPeerID
	}
	items := s.store.ListVisible(room, verifiedPeerID)
	writeJSON(w, http.StatusOK, map[string]any{
		"items": items,
	})
}

func (s *Server) handleUploadFile(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	room := hub.NormalizeRoom(q.Get("room"))
	senderID := strings.TrimSpace(q.Get("senderId"))
	senderName := hub.SanitizeDisplayName(q.Get("senderName"))
	visibility := strings.TrimSpace(q.Get("visibility"))
	customCode := strings.TrimSpace(q.Get("code"))
	targetPeerID := strings.TrimSpace(q.Get("targetPeerId"))
	rawTargetPeerIDs := parseCSVList(q.Get("targetPeerIds"))
	ttlSeconds := parseIntDefault(q.Get("ttlSeconds"), 0)
	maxDownloads := parseIntDefault(q.Get("maxDownloads"), 0)
	queryFileName := q.Get("fileName")

	if customCode != "" {
		if !s.codeLimiter.Allow(clientIPFromRequest(r)) {
			writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试")
			return
		}
		if err := s.store.CheckCodeAvailable(customCode); err != nil {
			if errors.Is(err, storage.ErrInvalidCode) {
				writeError(w, http.StatusBadRequest, "INVALID_CODE", "自定义取件码需为 4–8 位字母或数字")
				return
			}
			if errors.Is(err, storage.ErrCodeInUse) {
				writeError(w, http.StatusConflict, "CODE_IN_USE", "该取件码已被占用，请更换或留空自动生成")
				return
			}
		}
	}

	if senderID != "" && !s.verifyPeerAuth(r, senderID) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "发送方身份令牌无效或已过期")
		return
	}

	if senderName == "" && senderID != "" {
		if p, ok := s.hub.GetPeer(senderID); ok {
			senderName = p.DisplayName
		}
	}
	if senderName == "" {
		senderName = "局域网设备"
	}

	var targetIDs []string
	var targetNames []string
	if targetPeerID != "" || len(rawTargetPeerIDs) > 0 {
		var ok bool
		targetIDs, targetNames, ok = s.resolveOnlineTargets(room, targetPeerID, rawTargetPeerIDs)
		if !ok {
			writeError(w, http.StatusNotFound, "TARGET_OFFLINE", "目标设备当前不在线或不在同一房间")
			return
		}
	}

	// Bound request body size (even for chunked transfer-encoding) and set rolling idle read deadline.
	bodyLimit := s.cfg.MaxStorage
	if s.cfg.MaxFileSize > 0 && s.cfg.MaxFileSize < bodyLimit {
		bodyLimit = s.cfg.MaxFileSize
	}
	r.Body = http.MaxBytesReader(w, r.Body, bodyLimit+2*1024*1024)
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(60 * time.Second))

	// Early Content-Length check for immediate feedback before streaming body.
	if s.cfg.MaxFileSize > 0 && r.ContentLength > 0 && r.ContentLength > s.cfg.MaxFileSize+10*1024*1024 {
		writeError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", fmt.Sprintf("文件超过单文件大小上限 (%s)", humanBytes(s.cfg.MaxFileSize)))
		return
	}

	var (
		fileReader io.Reader
		fileName   string
		mimeType   string
	)

	ct := r.Header.Get("Content-Type")
	mediaType, _, _ := mime.ParseMediaType(ct)

	if mediaType == "multipart/form-data" {
		mr, err := r.MultipartReader()
		if err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_MULTIPART", "无效的表单上传请求")
			return
		}
		const (
			maxMetaParts = 32
			maxMetaBytes = 64 * 1024
		)
		metaParts := 0
		metaBytes := 0
		for {
			part, err := mr.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				var maxBytesErr *http.MaxBytesError
				if errors.As(err, &maxBytesErr) {
					writeError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", fmt.Sprintf("文件超过单文件大小上限 (%s)", humanBytes(s.cfg.MaxFileSize)))
					return
				}
				writeError(w, http.StatusBadRequest, "INVALID_MULTIPART", "读取上传流失败")
				return
			}
			formName := part.FormName()
			if formName == "file" {
				fileReader = part
				fileName = part.FileName()
				mimeType = part.Header.Get("Content-Type")
				break
			}

			metaParts++
			if metaParts > maxMetaParts {
				_ = part.Close()
				writeError(w, http.StatusBadRequest, "INVALID_MULTIPART", "表单字段数量超出上限")
				return
			}

			// Allow form fields sent before the file part as fallback to query params (bounded strictly).
			valBytes, rerr := io.ReadAll(io.LimitReader(part, 4096+1))
			_ = part.Close()
			if rerr != nil || len(valBytes) > 4096 {
				writeError(w, http.StatusBadRequest, "INVALID_MULTIPART", "表单字段体积超出上限")
				return
			}
			metaBytes += len(valBytes)
			if metaBytes > maxMetaBytes {
				writeError(w, http.StatusBadRequest, "INVALID_MULTIPART", "表单元数据体积超出上限")
				return
			}
			val := strings.TrimSpace(string(valBytes))
			switch formName {
			case "room":
				if q.Get("room") == "" && val != "" {
					room = hub.NormalizeRoom(val)
				}
			case "senderId":
				if senderID == "" {
					senderID = val
				}
			case "senderName":
				if q.Get("senderName") == "" && val != "" {
					senderName = hub.SanitizeDisplayName(val)
				}
			case "targetPeerId":
				if targetPeerID == "" && len(targetIDs) == 0 && val != "" {
					targetPeerID = val
				}
			case "targetPeerIds":
				if len(rawTargetPeerIDs) == 0 && len(targetIDs) == 0 && val != "" {
					rawTargetPeerIDs = parseCSVList(val)
				}
			case "ttlSeconds":
				if q.Get("ttlSeconds") == "" {
					ttlSeconds = parseIntDefault(val, 0)
				}
			case "maxDownloads":
				if q.Get("maxDownloads") == "" {
					maxDownloads = parseIntDefault(val, 0)
				}
			case "visibility":
				if visibility == "" && val != "" {
					visibility = val
				}
			case "code":
				if customCode == "" && val != "" {
					customCode = val
				}
			}
		}
		if fileReader == nil {
			writeError(w, http.StatusBadRequest, "MISSING_FILE", "请求中未包含文件字段 (file)")
			return
		}
	} else {
		// Support raw binary uploads (e.g. curl --data-binary).
		fileReader = r.Body
		fileName = queryFileName
		if fileName == "" {
			fileName = r.Header.Get("X-File-Name")
		}
		mimeType = ct
	}

	if fileName == "" {
		fileName = queryFileName
	}
	if fileName == "" {
		fileName = "unnamed-file"
	}

	if senderID != "" && !s.verifyPeerAuth(r, senderID) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "发送方身份令牌无效或已过期")
		return
	}

	if len(targetIDs) == 0 && (targetPeerID != "" || len(rawTargetPeerIDs) > 0) {
		var ok bool
		targetIDs, targetNames, ok = s.resolveOnlineTargets(room, targetPeerID, rawTargetPeerIDs)
		if !ok {
			writeError(w, http.StatusNotFound, "TARGET_OFFLINE", "目标设备当前不在线或不在同一房间")
			return
		}
	}

	var ttl time.Duration
	if ttlSeconds > 0 {
		ttl = time.Duration(ttlSeconds) * time.Second
	}

	item, err := s.store.SaveFile(r.Context(), storage.SaveFileParams{
		Room:            room,
		FileName:        fileName,
		MimeType:        mimeType,
		SenderID:        senderID,
		SenderName:      senderName,
		Visibility:      visibility,
		CustomCode:      customCode,
		TargetPeerIDs:   targetIDs,
		TargetPeerNames: targetNames,
		TTL:             ttl,
		MaxDownloads:    maxDownloads,
		OnProgress: func() {
			_ = rc.SetReadDeadline(time.Now().Add(60 * time.Second))
		},
	}, fileReader)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		switch {
		case errors.As(err, &maxBytesErr):
			writeError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", fmt.Sprintf("文件超过单文件大小上限 (%s)", humanBytes(s.cfg.MaxFileSize)))
		case errors.Is(err, storage.ErrInvalidCode):
			writeError(w, http.StatusBadRequest, "INVALID_CODE", "自定义取件码需为 4–8 位字母或数字")
		case errors.Is(err, storage.ErrCodeInUse):
			writeError(w, http.StatusConflict, "CODE_IN_USE", "该取件码已被占用，请更换或留空自动生成")
		case errors.Is(err, storage.ErrFileTooLarge):
			writeError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", fmt.Sprintf("文件超过单文件大小上限 (%s)", humanBytes(s.cfg.MaxFileSize)))
		case errors.Is(err, storage.ErrStorageFull):
			writeError(w, http.StatusInsufficientStorage, "STORAGE_FULL", fmt.Sprintf("临时存储已达上限 (%s)，请稍后重试或清理旧文件", humanBytes(s.cfg.MaxStorage)))
		case errors.Is(err, r.Context().Err()):
			writeError(w, http.StatusRequestTimeout, "UPLOAD_CANCELLED", "上传已取消或中断")
		default:
			writeError(w, http.StatusInternalServerError, "UPLOAD_FAILED", "保存上传文件失败")
		}
		return
	}

	s.notifyItemAdded(*item)
	writeJSON(w, http.StatusCreated, item)
}

func (s *Server) handleDownloadFile(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	s.serveStoredFile(w, r, id)
}

func (s *Server) handleDownloadByCode(w http.ResponseWriter, r *http.Request) {
	if !s.codeLimiter.Allow(clientIPFromRequest(r)) {
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "取件码请求过于频繁，请稍后再试")
		return
	}
	code := strings.TrimSpace(r.PathValue("code"))
	item, err := s.store.GetByCode(code)
	if err != nil {
		if errors.Is(err, storage.ErrExpired) {
			writeError(w, http.StatusGone, "ITEM_EXPIRED", "文件已过期并自动清理")
			return
		}
		writeError(w, http.StatusNotFound, "CODE_NOT_FOUND", "取件码无效或文件已被销毁")
		return
	}
	if item.Kind != "file" {
		writeError(w, http.StatusBadRequest, "NOT_A_FILE", "该取件码对应的是文本内容而非文件")
		return
	}
	s.serveStoredFile(w, r, item.ID)
}

func (s *Server) serveStoredFile(w http.ResponseWriter, r *http.Request, id string) {
	item, filePath, release, err := s.store.AcquireFileForDownload(id)
	if err != nil {
		switch {
		case errors.Is(err, storage.ErrExpired):
			writeError(w, http.StatusGone, "ITEM_EXPIRED", "文件已过期并自动清理")
		case errors.Is(err, storage.ErrNotAFile):
			writeError(w, http.StatusBadRequest, "NOT_A_FILE", "该条目不是文件")
		default:
			writeError(w, http.StatusNotFound, "NOT_FOUND", "文件不存在或已被清理")
		}
		return
	}

	completed := false
	defer func() {
		release(completed)
	}()

	f, err := os.Open(filePath)
	if err != nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "临时文件已不存在")
		return
	}
	defer func() { _ = f.Close() }()

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", storage.ContentDispositionHeader(item.Name))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")

	// Prevent burn-after-reading bypass via multi-range requests (multipart/byteranges omits top-level Content-Range).
	serveReq := r
	if item.MaxDownloads > 0 && strings.Contains(r.Header.Get("Range"), ",") {
		serveReq = r.Clone(r.Context())
		serveReq.Header.Del("Range")
	}

	cw := &countingResponseWriter{ResponseWriter: w, status: http.StatusOK}
	http.ServeContent(cw, serveReq, item.Name, item.CreatedAt, f)

	if r.Method == http.MethodGet && cw.writeErr == nil {
		switch cw.status {
		case http.StatusOK:
			if cw.bytesWritten == item.Size {
				completed = true
			}
		case http.StatusPartialContent:
			if isFinalRangeComplete(cw.Header().Get("Content-Range"), cw.bytesWritten, item.Size) {
				completed = true
			}
		}
	}
}

func (s *Server) handleDeleteFile(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	room := strings.TrimSpace(r.URL.Query().Get("room"))
	if room != "" {
		room = hub.NormalizeRoom(room)
	}
	deleteToken := strings.TrimSpace(r.Header.Get("X-Delete-Token"))
	if deleteToken == "" {
		deleteToken = strings.TrimSpace(r.URL.Query().Get("token"))
	}
	requestedPeerID := strings.TrimSpace(r.URL.Query().Get("peerId"))
	verifiedPeerID := ""
	if requestedPeerID != "" && s.verifyPeerAuth(r, requestedPeerID) {
		verifiedPeerID = requestedPeerID
	}

	if err := s.store.Delete(id, room, deleteToken, verifiedPeerID); err != nil {
		if errors.Is(err, storage.ErrForbidden) {
			writeError(w, http.StatusForbidden, "FORBIDDEN", "仅发送者本人可销毁该暂存条目")
			return
		}
		writeError(w, http.StatusNotFound, "NOT_FOUND", "条目不存在或已被清理")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted": true,
		"id":      id,
	})
}

func (s *Server) handleCreateText(w http.ResponseWriter, r *http.Request) {
	if !requireJSONContentType(w, r) {
		return
	}
	setBodyReadDeadline(w, 20*time.Second)
	var body struct {
		Room          string   `json:"room"`
		SenderID      string   `json:"senderId"`
		SenderName    string   `json:"senderName"`
		Visibility    string   `json:"visibility"`
		Code          string   `json:"code"`
		TargetPeerID  string   `json:"targetPeerId"`
		TargetPeerIDs []string `json:"targetPeerIds"`
		Content       string   `json:"content"`
		TTLSeconds    int      `json:"ttlSeconds"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, storage.MaxTextSize*2+16384)
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			writeError(w, http.StatusRequestEntityTooLarge, "TEXT_TOO_LARGE", "文本超过 1MB 上限")
			return
		}
		writeError(w, http.StatusBadRequest, "INVALID_JSON", "请求体格式无效")
		return
	}

	if strings.TrimSpace(body.Code) != "" && !s.codeLimiter.Allow(clientIPFromRequest(r)) {
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后再试")
		return
	}

	room := hub.NormalizeRoom(body.Room)
	senderID := strings.TrimSpace(body.SenderID)
	if senderID != "" && !s.verifyPeerAuth(r, senderID) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "发送方身份令牌无效或已过期")
		return
	}
	senderName := hub.SanitizeDisplayName(body.SenderName)
	if senderName == "" && senderID != "" {
		if p, ok := s.hub.GetPeer(senderID); ok {
			senderName = p.DisplayName
		}
	}
	if senderName == "" {
		senderName = "局域网设备"
	}

	var targetIDs []string
	var targetNames []string
	if strings.TrimSpace(body.TargetPeerID) != "" || len(body.TargetPeerIDs) > 0 {
		var ok bool
		targetIDs, targetNames, ok = s.resolveOnlineTargets(room, body.TargetPeerID, body.TargetPeerIDs)
		if !ok {
			writeError(w, http.StatusNotFound, "TARGET_OFFLINE", "目标设备当前不在线或不在同一房间")
			return
		}
	}

	var ttl time.Duration
	if body.TTLSeconds > 0 {
		ttl = time.Duration(body.TTLSeconds) * time.Second
	}

	item, err := s.store.SaveText(storage.SaveTextParams{
		Room:            room,
		Content:         body.Content,
		SenderID:        strings.TrimSpace(body.SenderID),
		SenderName:      senderName,
		Visibility:      body.Visibility,
		CustomCode:      body.Code,
		TargetPeerIDs:   targetIDs,
		TargetPeerNames: targetNames,
		TTL:             ttl,
	})
	if err != nil {
		switch {
		case errors.Is(err, storage.ErrInvalidCode):
			writeError(w, http.StatusBadRequest, "INVALID_CODE", "自定义取件码需为 4–8 位字母或数字")
		case errors.Is(err, storage.ErrCodeInUse):
			writeError(w, http.StatusConflict, "CODE_IN_USE", "该取件码已被占用，请更换或留空自动生成")
		case errors.Is(err, storage.ErrEmptyText):
			writeError(w, http.StatusBadRequest, "EMPTY_TEXT", "文本内容不能为空")
		case errors.Is(err, storage.ErrTextTooLarge):
			writeError(w, http.StatusRequestEntityTooLarge, "TEXT_TOO_LARGE", "文本超过 1MB 上限")
		default:
			writeError(w, http.StatusInternalServerError, "TEXT_SAVE_FAILED", "保存文本失败")
		}
		return
	}

	s.notifyItemAdded(*item)
	writeJSON(w, http.StatusCreated, item)
}

func (s *Server) handleLookupCode(w http.ResponseWriter, r *http.Request) {
	if !s.codeLimiter.Allow(clientIPFromRequest(r)) {
		writeError(w, http.StatusTooManyRequests, "RATE_LIMITED", "取件码查询过于频繁，请稍后再试")
		return
	}
	code := strings.TrimSpace(r.PathValue("code"))
	item, err := s.store.GetByCode(code)
	if err != nil {
		if errors.Is(err, storage.ErrExpired) {
			writeError(w, http.StatusGone, "ITEM_EXPIRED", "内容已过期并自动清理")
			return
		}
		writeError(w, http.StatusNotFound, "CODE_NOT_FOUND", "取件码无效或已销毁")
		return
	}
	writeJSON(w, http.StatusOK, item)
}

func (s *Server) handleCreatePipe(w http.ResponseWriter, r *http.Request) {
	if !requireJSONContentType(w, r) {
		return
	}
	setBodyReadDeadline(w, 20*time.Second)
	var body struct {
		Room         string `json:"room"`
		SenderID     string `json:"senderId"`
		SenderName   string `json:"senderName"`
		TargetPeerID string `json:"targetPeerId"`
		FileName     string `json:"fileName"`
		FileSize     int64  `json:"fileSize"`
		MimeType     string `json:"mimeType"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 32*1024)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "INVALID_JSON", "请求体格式无效")
		return
	}

	room := hub.NormalizeRoom(body.Room)
	senderID := strings.TrimSpace(body.SenderID)
	targetPeerID := strings.TrimSpace(body.TargetPeerID)
	if senderID == "" || targetPeerID == "" {
		writeError(w, http.StatusBadRequest, "INVALID_PEERS", "缺少发送方或接收方标识")
		return
	}
	if senderID == targetPeerID {
		writeError(w, http.StatusBadRequest, "SELF_PIPE", "不能向当前设备自身发起直通传输")
		return
	}

	sender, ok := s.hub.GetPeer(senderID)
	if !ok || sender.Room != room {
		writeError(w, http.StatusBadRequest, "SENDER_OFFLINE", "发送方未连接房间 WebSocket")
		return
	}
	if !s.verifyPeerAuth(r, senderID) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "发送方身份令牌无效")
		return
	}
	target, ok := s.hub.GetPeer(targetPeerID)
	if !ok || target.Room != room {
		writeError(w, http.StatusNotFound, "TARGET_OFFLINE", "目标设备当前不在线或不在同一房间")
		return
	}

	senderName := hub.SanitizeDisplayName(body.SenderName)
	if senderName == "" {
		senderName = sender.DisplayName
	}

	created, err := s.pipes.CreateOffer(pipe.CreateParams{
		Room:           room,
		SenderID:       senderID,
		SenderName:     senderName,
		TargetPeerID:   targetPeerID,
		TargetPeerName: target.DisplayName,
		FileName:       body.FileName,
		FileSize:       body.FileSize,
		MimeType:       body.MimeType,
	})
	if err != nil {
		if errors.Is(err, pipe.ErrFileTooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", fmt.Sprintf("文件超过单文件大小上限 (%s)", humanBytes(s.cfg.MaxFileSize)))
			return
		}
		if errors.Is(err, pipe.ErrTooManySessions) {
			writeError(w, http.StatusTooManyRequests, "TOO_MANY_PIPES", "当前活跃直通会话过多，请稍后再试")
			return
		}
		writeError(w, http.StatusBadRequest, "PIPE_CREATE_FAILED", err.Error())
		return
	}

	downloadURL := fmt.Sprintf("/api/pipes/%s/download?token=%s", created.Offer.ID, created.DownloadToken)
	s.hub.SendToPeer(targetPeerID, "pipe_offer", map[string]any{
		"pipe":          created.Offer,
		"downloadToken": created.DownloadToken,
		"downloadUrl":   downloadURL,
	})

	writeJSON(w, http.StatusCreated, map[string]any{
		"pipe":        created.Offer,
		"uploadToken": created.UploadToken,
	})
}

func (s *Server) handleRejectPipe(w http.ResponseWriter, r *http.Request) {
	if !requireJSONContentType(w, r) {
		return
	}
	setBodyReadDeadline(w, 20*time.Second)
	id := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		PeerID string `json:"peerId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "INVALID_JSON", "请求体格式无效")
		return
	}
	peerID := strings.TrimSpace(body.PeerID)
	if !s.verifyPeerAuth(r, peerID) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "身份令牌无效，无权拒绝该直通会话")
		return
	}

	err := s.pipes.Reject(id, peerID)
	if err != nil {
		switch {
		case errors.Is(err, pipe.ErrNotFound):
			writeError(w, http.StatusNotFound, "PIPE_NOT_FOUND", "直通会话不存在或已结束")
		case errors.Is(err, pipe.ErrForbidden):
			writeError(w, http.StatusForbidden, "FORBIDDEN", "无权操作该直通会话")
		default:
			writeError(w, http.StatusConflict, "INVALID_STATE", "当前状态无法拒绝该传输")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "rejected"})
}

func (s *Server) handleCancelPipe(w http.ResponseWriter, r *http.Request) {
	if !requireJSONContentType(w, r) {
		return
	}
	setBodyReadDeadline(w, 20*time.Second)
	id := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		PeerID string `json:"peerId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "INVALID_JSON", "请求体格式无效")
		return
	}
	peerID := strings.TrimSpace(body.PeerID)
	if !s.verifyPeerAuth(r, peerID) {
		writeError(w, http.StatusForbidden, "FORBIDDEN", "身份令牌无效，无权取消该直通会话")
		return
	}

	err := s.pipes.Cancel(id, peerID)
	if err != nil {
		switch {
		case errors.Is(err, pipe.ErrNotFound):
			writeError(w, http.StatusNotFound, "PIPE_NOT_FOUND", "直通会话不存在或已结束")
		case errors.Is(err, pipe.ErrForbidden):
			writeError(w, http.StatusForbidden, "FORBIDDEN", "无权取消该直通会话")
		default:
			writeError(w, http.StatusConflict, "INVALID_STATE", "直通会话已结束")
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "cancelled"})
}

func (s *Server) handleHeadPipe(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	token := strings.TrimSpace(r.URL.Query().Get("token"))

	offer, err := s.pipes.PeekOffer(id, token)
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		switch {
		case errors.Is(err, pipe.ErrNotFound):
			w.WriteHeader(http.StatusNotFound)
		case errors.Is(err, pipe.ErrForbidden):
			w.WriteHeader(http.StatusForbidden)
		default:
			w.WriteHeader(http.StatusConflict)
		}
		return
	}

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", storage.ContentDispositionHeader(offer.FileName))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	if offer.FileSize >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(offer.FileSize, 10))
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Server) handleDownloadPipe(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	token := strings.TrimSpace(r.URL.Query().Get("token"))

	err := s.pipes.ServeDownload(r.Context(), id, token, w)
	if err != nil {
		switch {
		case errors.Is(err, pipe.ErrNotFound):
			writeError(w, http.StatusNotFound, "PIPE_NOT_FOUND", "直通会话不存在或已过期")
		case errors.Is(err, pipe.ErrForbidden):
			writeError(w, http.StatusForbidden, "FORBIDDEN", "下载令牌无效")
		case errors.Is(err, pipe.ErrInvalidState):
			writeError(w, http.StatusConflict, "INVALID_STATE", "该直通传输已被接收或已结束")
		case errors.Is(err, pipe.ErrUploadTimeout):
			writeError(w, http.StatusRequestTimeout, "UPLOAD_TIMEOUT", "等待发送方开始推流超时")
		case errors.Is(err, pipe.ErrCancelled):
			// If headers weren't written yet, return conflict; otherwise client already saw abort.
			if w.Header().Get("Content-Disposition") == "" {
				writeError(w, http.StatusConflict, "PIPE_CANCELLED", "直通传输已取消")
			}
		}
	}
}

func (s *Server) handleUploadPipe(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	token := strings.TrimSpace(r.URL.Query().Get("token"))

	written, err := s.pipes.ServeUpload(r.Context(), id, token, r.Body, http.NewResponseController(w))
	if err != nil {
		switch {
		case errors.Is(err, pipe.ErrNotFound):
			writeError(w, http.StatusNotFound, "PIPE_NOT_FOUND", "直通会话不存在或已结束")
		case errors.Is(err, pipe.ErrForbidden):
			writeError(w, http.StatusForbidden, "FORBIDDEN", "上传令牌无效")
		case errors.Is(err, pipe.ErrInvalidState):
			writeError(w, http.StatusConflict, "INVALID_STATE", "接收方尚未准备好或传输已结束")
		case errors.Is(err, pipe.ErrFileTooLarge):
			writeError(w, http.StatusRequestEntityTooLarge, "FILE_TOO_LARGE", fmt.Sprintf("文件超过单文件大小上限 (%s)", humanBytes(s.cfg.MaxFileSize)))
		case errors.Is(err, pipe.ErrSizeMismatch):
			writeError(w, http.StatusBadRequest, "SIZE_MISMATCH", "上传流大小与声明不一致")
		default:
			writeError(w, http.StatusBadGateway, "PIPE_INTERRUPTED", "直通传输已中断")
		}
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":           "completed",
		"bytesTransferred": written,
	})
}

func (s *Server) notifyItemAdded(item storage.TempItem) {
	item.DeleteToken = "" // Never broadcast private deleteToken over WebSocket
	s.dispatchItemEvent(item, "item_added", item)
}

func (s *Server) dispatchItemEvent(item storage.TempItem, eventType string, payload any) {
	if item.IsCodePrivate() {
		if item.SenderID != "" {
			s.hub.SendToPeer(item.SenderID, eventType, payload)
		}
		return
	}
	if item.IsTargeted() {
		recipients := make(map[string]struct{})
		for _, id := range item.EffectiveTargetPeerIDs() {
			recipients[id] = struct{}{}
		}
		if item.SenderID != "" {
			recipients[item.SenderID] = struct{}{}
		}
		for peerID := range recipients {
			s.hub.SendToPeer(peerID, eventType, payload)
		}
		return
	}
	s.hub.BroadcastRoom(item.Room, eventType, payload, "")
}

func (s *Server) resolveOnlineTargets(room, single string, multi []string) ([]string, []string, bool) {
	seen := make(map[string]struct{})
	ids := make([]string, 0, len(multi)+1)
	names := make([]string, 0, len(multi)+1)

	check := func(raw string) {
		id := strings.TrimSpace(raw)
		if id == "" {
			return
		}
		if _, dup := seen[id]; dup {
			return
		}
		seen[id] = struct{}{}
		if peer, ok := s.hub.GetPeer(id); ok && peer.Room == room {
			ids = append(ids, peer.ID)
			names = append(names, peer.DisplayName)
		}
	}

	check(single)
	for _, id := range multi {
		check(id)
	}
	if len(ids) == 0 {
		return nil, nil, false
	}
	return ids, names, true
}

func parseCSVList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if trimmed := strings.TrimSpace(p); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

type countingResponseWriter struct {
	http.ResponseWriter
	status       int
	bytesWritten int64
	writeErr     error
}

func (cw *countingResponseWriter) WriteHeader(code int) {
	cw.status = code
	cw.ResponseWriter.WriteHeader(code)
}

func (cw *countingResponseWriter) Write(p []byte) (int, error) {
	n, err := cw.ResponseWriter.Write(p)
	cw.bytesWritten += int64(n)
	if err != nil {
		cw.writeErr = err
	}
	return n, err
}

func (cw *countingResponseWriter) Flush() {
	if f, ok := cw.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// isFinalRangeComplete parses "bytes start-end/total" and checks whether the final byte was fully written.
func isFinalRangeComplete(contentRange string, bytesWritten, totalSize int64) bool {
	if !strings.HasPrefix(contentRange, "bytes ") {
		return false
	}
	rest := strings.TrimPrefix(contentRange, "bytes ")
	slash := strings.IndexByte(rest, '/')
	if slash <= 0 {
		return false
	}
	rangePart := rest[:slash]
	dash := strings.IndexByte(rangePart, '-')
	if dash <= 0 {
		return false
	}
	start, err1 := strconv.ParseInt(rangePart[:dash], 10, 64)
	end, err2 := strconv.ParseInt(rangePart[dash+1:], 10, 64)
	if err1 != nil || err2 != nil || end < start {
		return false
	}
	expectedBytes := end - start + 1
	return end == totalSize-1 && bytesWritten == expectedBytes
}

func parseIntDefault(raw string, fallback int) int {
	v, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return fallback
	}
	return v
}

func humanBytes(b int64) string {
	const unit = 1024
	if b < unit {
		return fmt.Sprintf("%d B", b)
	}
	div, exp := int64(unit), 0
	for n := b / unit; n >= unit && exp < 4; n /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %cB", float64(b)/float64(div), "KMGT"[exp])
}

