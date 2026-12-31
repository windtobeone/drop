package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"drop/internal/config"
	"drop/internal/server"
)

func main() {
	cfg, err := config.Load(os.Args[1:])
	if err != nil {
		log.Fatalf("configuration error: %v", err)
	}

	srv, err := server.New(cfg)
	if err != nil {
		log.Fatalf("failed to initialize server: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	drainCtx, drainCancel := context.WithCancel(context.Background())
	defer drainCancel()

	srv.StartBackground(ctx)
	httpSrv := server.NewHTTPServer(cfg.Addr, srv.Handler())
	httpSrv.BaseContext = func(_ net.Listener) context.Context {
		return drainCtx
	}

	lanURLs := server.DetectLANURLs(cfg.Addr, cfg.HasTLS(), cfg.PublicURL)
	proto := "HTTP"
	if cfg.HasTLS() {
		proto = "HTTPS"
	}
	log.Printf("Drop v%s listening on %s (%s)", config.Version, cfg.Addr, proto)
	log.Printf("Limits: max-file=%d bytes, max-storage=%d bytes, default-ttl=%s, data-dir=%s",
		cfg.MaxFileSize, cfg.MaxStorage, cfg.DefaultTTL, cfg.DataDir)
	for _, u := range lanURLs {
		log.Printf("LAN access: %s", u)
	}

	errCh := make(chan error, 1)
	go func() {
		var serveErr error
		if cfg.HasTLS() {
			serveErr = httpSrv.ListenAndServeTLS(cfg.TLSCert, cfg.TLSKey)
		} else {
			serveErr = httpSrv.ListenAndServe()
		}
		if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
		}
		close(errCh)
	}()

	select {
	case <-ctx.Done():
		log.Printf("Shutting down Drop server...")
	case err := <-errCh:
		if err != nil {
			log.Fatalf("server error: %v", err)
		}
	}

	// Phase 1: Close long-lived WS & pipe connections and cancel base request contexts.
	srv.CloseConnections()
	drainCancel()

	// Phase 2: Stop accepting new connections and wait for active HTTP handlers to exit.
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown warning: %v; forcing close", err)
		_ = httpSrv.Close()
	}

	// Phase 3: Clean up temporary storage only after all HTTP handlers have drained.
	srv.CloseStore()
	log.Printf("Drop stopped cleanly.")
}
