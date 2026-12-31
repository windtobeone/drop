package server

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strings"
	"time"

	"drop/internal/config"
	"drop/internal/hub"
	"drop/internal/pipe"
	"drop/internal/storage"
	embeddedweb "drop/internal/web"
)

// Server wires together HTTP/HTTPS routes, WebSocket hub, TempStore, and PipeManager.
type Server struct {
	cfg    *config.Config
	hub    *hub.Hub
	store  *storage.Store
	pipes  *pipe.Manager
	mux    *http.ServeMux
	assets fs.FS
}

// New constructs a fully wired Drop Server instance.
func New(cfg *config.Config) (*Server, error) {
	assets, err := embeddedweb.Assets()
	if err != nil {
		return nil, err
	}

	h := hub.NewHub()
	s := &Server{
		cfg:    cfg,
		hub:    h,
		mux:    http.NewServeMux(),
		assets: assets,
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

// StartBackground launches periodic cleanup workers bound to ctx.
func (s *Server) StartBackground(ctx context.Context) {
	s.store.StartCleanupLoop(ctx, s.cfg.CleanupInterval)
}

// Close releases active connections, pipes, and temporary files.
func (s *Server) Close() {
	s.pipes.CloseAll()
	s.hub.CloseAll()
	if s.cfg.CleanOnStart {
		s.store.Close()
	}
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

func (s *Server) withMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("[panic] %s %s: %v", r.Method, r.URL.Path, rec)
				writeError(w, http.StatusInternalServerError, "INTERNAL_ERROR", "服务器内部错误")
			}
		}()

		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")

		// Enforce same-origin Origin check on state-changing HTTP methods (prevents cross-site simple-POST mutations).
		if r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodDelete || r.Method == http.MethodPatch {
			if !s.isAllowedOrigin(r) {
				writeError(w, http.StatusForbidden, "ORIGIN_FORBIDDEN", "拒绝来自非同源站点的写操作请求")
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleSPA(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "接口不存在")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "不支持的请求方法")
		return
	}

	cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if cleanPath == "" {
		cleanPath = "index.html"
	}

	if f, err := s.assets.Open(cleanPath); err == nil {
		stat, serr := f.Stat()
		_ = f.Close()
		if serr == nil && !stat.IsDir() {
			if strings.HasPrefix(cleanPath, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else if cleanPath == "index.html" {
				w.Header().Set("Cache-Control", "no-cache")
			}
			http.FileServer(http.FS(s.assets)).ServeHTTP(w, r)
			return
		}
	}

	// SPA fallback to index.html
	idx, err := s.assets.Open("index.html")
	if err != nil {
		writeError(w, http.StatusNotFound, "FRONTEND_MISSING", "前端资源未构建")
		return
	}
	defer func() { _ = idx.Close() }()

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}
	_, _ = io.Copy(w, idx)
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

