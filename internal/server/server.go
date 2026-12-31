package server

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"path"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"drop/internal/config"
	"drop/internal/hub"
	"drop/internal/pipe"
	"drop/internal/storage"
	embeddedweb "drop/internal/web"
)

const spaContentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

type embeddedAsset struct {
	data        []byte
	contentType string
	etag        string
}

// Server wires together HTTP/HTTPS routes, WebSocket hub, TempStore, and PipeManager.
type Server struct {
	cfg         *config.Config
	hub         *hub.Hub
	store       *storage.Store
	pipes       *pipe.Manager
	mux         *http.ServeMux
	assets      map[string]embeddedAsset
	codeLimiter *ipRateLimiter
}

// New constructs a fully wired Drop Server instance.
func New(cfg *config.Config) (*Server, error) {
	assetsFS, err := embeddedweb.Assets()
	if err != nil {
		return nil, err
	}
	assetMap, err := loadEmbeddedAssets(assetsFS)
	if err != nil {
		return nil, err
	}

	h := hub.NewHub()
	s := &Server{
		cfg:         cfg,
		hub:         h,
		mux:         http.NewServeMux(),
		assets:      assetMap,
		codeLimiter: newIPRateLimiter(0.5, 20, 4096),
	}

	store, err := storage.NewStore(
		cfg.DataDir,
		cfg.MaxFileSize,
		cfg.MaxStorage,
		cfg.DefaultTTL,
		cfg.MaxTTL,
		cfg.CleanOnStart,
		storage.Callbacks{
			OnItemRemoved: func(item storage.TempItem, reason string) {
				s.dispatchItemEvent(item, "item_removed", map[string]string{
					"id":     item.ID,
					"reason": reason,
				})
			},
			OnItemUpdated: func(item storage.TempItem) {
				s.dispatchItemEvent(item, "item_updated", item)
			},
			OnStorageUpdated: func(used, max int64) {
				h.BroadcastAll("storage_updated", map[string]int64{
					"used": used,
					"max":  max,
				})
			},
		},
	)
	if err != nil {
		return nil, err
	}
	s.store = store

	pipes := pipe.NewManager(cfg.MaxFileSize, cfg.PipeTimeout, pipe.Callbacks{
		OnReady: func(offer pipe.Offer, uploadURL string) {
			h.SendToPeer(offer.SenderID, "pipe_ready", map[string]string{
				"id":        offer.ID,
				"uploadUrl": uploadURL,
			})
		},
		OnProgress: func(offer pipe.Offer, bytesTransferred, totalBytes int64) {
			payload := map[string]any{
				"id":               offer.ID,
				"bytesTransferred": bytesTransferred,
				"totalBytes":       totalBytes,
			}
			h.SendToPeer(offer.SenderID, "pipe_progress", payload)
			h.SendToPeer(offer.TargetPeerID, "pipe_progress", payload)
		},
		OnCompleted: func(offer pipe.Offer, bytesTransferred int64) {
			payload := map[string]any{
				"id":               offer.ID,
				"bytesTransferred": bytesTransferred,
			}
			h.SendToPeer(offer.SenderID, "pipe_completed", payload)
			h.SendToPeer(offer.TargetPeerID, "pipe_completed", payload)
		},
		OnRejected: func(offer pipe.Offer, reason string) {
			h.SendToPeer(offer.SenderID, "pipe_rejected", map[string]string{
				"id":     offer.ID,
				"reason": reason,
			})
		},
		OnClosed: func(offer pipe.Offer, status, reason string) {
			payload := map[string]string{
				"id":     offer.ID,
				"status": status,
				"reason": reason,
			}
			h.SendToPeer(offer.SenderID, "pipe_closed", payload)
			h.SendToPeer(offer.TargetPeerID, "pipe_closed", payload)
		},
	})
	s.pipes = pipes

	h.SetOnDisconnect(func(peer hub.PeerInfo) {
		pipes.CancelWaitingByPeer(peer.ID)
	})
	h.SetOnRename(func(peer hub.PeerInfo) {
		store.UpdatePeerName(peer.ID, peer.DisplayName)
	})

	s.registerRoutes()
	return s, nil
}

func loadEmbeddedAssets(fsys fs.FS) (map[string]embeddedAsset, error) {
	out := make(map[string]embeddedAsset)
	err := fs.WalkDir(fsys, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || p == "." {
			return nil
		}
		// Never serve dot-prefixed internal files (such as .gitkeep).
		for _, seg := range strings.Split(p, "/") {
			if strings.HasPrefix(seg, ".") {
				return nil
			}
		}
		data, rerr := fs.ReadFile(fsys, p)
		if rerr != nil {
			return rerr
		}
		sum := sha256.Sum256(data)
		ct := mime.TypeByExtension(path.Ext(p))
		if ct == "" {
			ct = http.DetectContentType(data)
		}
		out[p] = embeddedAsset{
			data:        data,
			contentType: ct,
			etag:        `"` + hex.EncodeToString(sum[:16]) + `"`,
		}
		return nil
	})
	return out, err
}

// StartBackground launches periodic cleanup workers bound to ctx.
func (s *Server) StartBackground(ctx context.Context) {
	s.store.StartCleanupLoop(ctx, s.cfg.CleanupInterval)
}

// CloseConnections closes long-lived pipe streams and WebSocket connections (shutdown phase 1).
func (s *Server) CloseConnections() {
	s.pipes.CloseAll()
	s.hub.CloseAll()
}

// CloseStore removes temporary files after HTTP handlers have drained (shutdown phase 2).
func (s *Server) CloseStore() {
	if s.cfg.CleanOnStart {
		s.store.Close()
	}
}

// Close releases active connections, pipes, and temporary files.
func (s *Server) Close() {
	s.CloseConnections()
	s.CloseStore()
}

// Handler returns the root HTTP handler wrapped with security headers and panic recovery.
func (s *Server) Handler() http.Handler {
	return s.withMiddleware(s.mux)
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/info", s.handleInfo)
	s.mux.HandleFunc("GET /api/ws", s.handleWS)

	s.mux.HandleFunc("GET /api/rooms/{room}/items", s.handleListRoomItems)
	s.mux.HandleFunc("POST /api/files", s.handleUploadFile)
	s.mux.HandleFunc("GET /api/files/{id}/download", s.handleDownloadFile)
	s.mux.HandleFunc("HEAD /api/files/{id}/download", s.handleDownloadFile)
	s.mux.HandleFunc("DELETE /api/files/{id}", s.handleDeleteFile)

	s.mux.HandleFunc("POST /api/texts", s.handleCreateText)
	s.mux.HandleFunc("GET /api/codes/{code}", s.handleLookupCode)
	s.mux.HandleFunc("GET /api/codes/{code}/download", s.handleDownloadByCode)
	s.mux.HandleFunc("HEAD /api/codes/{code}/download", s.handleDownloadByCode)

	s.mux.HandleFunc("POST /api/pipes", s.handleCreatePipe)
	s.mux.HandleFunc("POST /api/pipes/{id}/reject", s.handleRejectPipe)
	s.mux.HandleFunc("POST /api/pipes/{id}/cancel", s.handleCancelPipe)
	s.mux.HandleFunc("HEAD /api/pipes/{id}/download", s.handleHeadPipe)
	s.mux.HandleFunc("GET /api/pipes/{id}/download", s.handleDownloadPipe)
	s.mux.HandleFunc("PUT /api/pipes/{id}/upload", s.handleUploadPipe)

	s.mux.HandleFunc("/", s.handleSPA)
}

type headerTrackingResponseWriter struct {
	http.ResponseWriter
	wroteHeader bool
}

func (rw *headerTrackingResponseWriter) WriteHeader(code int) {
	rw.wroteHeader = true
	rw.ResponseWriter.WriteHeader(code)
}

func (rw *headerTrackingResponseWriter) Write(p []byte) (int, error) {
	rw.wroteHeader = true
	return rw.ResponseWriter.Write(p)
}

func (rw *headerTrackingResponseWriter) Flush() {
	if f, ok := rw.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (rw *headerTrackingResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := rw.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}
	return nil, nil, errors.New("underlying ResponseWriter does not support hijacking")
}

func (rw *headerTrackingResponseWriter) Unwrap() http.ResponseWriter {
	return rw.ResponseWriter
}

func (s *Server) withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tw := &headerTrackingResponseWriter{ResponseWriter: w}
		defer func() {
			if rec := recover(); rec != nil {
				if rec == http.ErrAbortHandler {
					panic(rec)
				}
				log.Printf("[panic] %s %s: %v\n%s", r.Method, r.URL.Path, rec, debug.Stack())
				if !tw.wroteHeader {
					writeError(tw, http.StatusInternalServerError, "INTERNAL_ERROR", "服务器内部错误")
				}
			}
		}()

		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Content-Security-Policy", spaContentSecurityPolicy)
		if r.TLS != nil {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		}

		// Enforce same-origin Origin check on state-changing HTTP methods.
		if r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodDelete || r.Method == http.MethodPatch {
			if !s.isAllowedOrigin(r) {
				writeError(tw, http.StatusForbidden, "ORIGIN_FORBIDDEN", "拒绝来自非同源站点的写操作请求")
				return
			}
		}

		next.ServeHTTP(tw, r)
	})
}

func hasDotSegment(rawPath string) bool {
	for _, seg := range strings.Split(rawPath, "/") {
		if strings.HasPrefix(seg, ".") && seg != "" {
			return true
		}
	}
	return false
}

func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" {
		return false
	}
	if strings.TrimSpace(ifNoneMatch) == "*" {
		return true
	}
	for _, part := range strings.Split(ifNoneMatch, ",") {
		cand := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(part), "W/"))
		if cand == etag {
			return true
		}
	}
	return false
}

func (s *Server) serveEmbeddedAsset(w http.ResponseWriter, r *http.Request, asset embeddedAsset, cacheControl string) {
	w.Header().Set("Content-Type", asset.contentType)
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", asset.etag)
	if etagMatches(r.Header.Get("If-None-Match"), asset.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(asset.data)))
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(asset.data)
}

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "接口不存在")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "不支持的请求方法")
		return
	}

	// Block dot-prefixed sensitive/internal paths (/.env, /.git/HEAD, /.gitkeep, etc.).
	if hasDotSegment(r.URL.Path) {
		http.NotFound(w, r)
		return
	}

	cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if cleanPath == "" {
		cleanPath = "index.html"
	}

	if asset, ok := s.assets[cleanPath]; ok {
		cc := "no-cache"
		if strings.HasPrefix(cleanPath, "assets/") {
			cc = "public, max-age=31536000, immutable"
		}
		s.serveEmbeddedAsset(w, r, asset, cc)
		return
	}

	// Missing static assets or file-extension paths must return 404, not SPA index.html.
	if strings.HasPrefix(cleanPath, "assets/") || path.Ext(cleanPath) != "" {
		http.NotFound(w, r)
		return
	}

	idx, ok := s.assets["index.html"]
	if !ok {
		writeError(w, http.StatusNotFound, "FRONTEND_MISSING", "前端资源未构建")
		return
	}
	s.serveEmbeddedAsset(w, r, idx, "no-cache")
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}

// NewHTTPServer builds a streaming-safe net/http server with no arbitrary body read/write timeouts.
func NewHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
}
