package config

import (
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"time"
)

// Version can be overridden at build time via -ldflags "-X drop/internal/config.Version=...".
var Version = "1.0.0"

const (
	DefaultRoom = "lobby"

	DefaultMaxFileSize = int64(5) << 30  // 5 GiB
	DefaultMaxStorage  = int64(10) << 30 // 10 GiB
	DefaultTTL         = 30 * time.Minute
	DefaultMaxTTL      = 24 * time.Hour
	DefaultCleanupInt  = 15 * time.Second
	DefaultPipeTimeout = 60 * time.Second
)

// Config defines all runtime parameters for Drop.
type Config struct {
	Addr            string
	TLSCert         string
	TLSKey          string
	PublicURL       string
	DataDir         string
	MaxFileSize     int64
	MaxStorage      int64
	DefaultTTL      time.Duration
	MaxTTL          time.Duration
	CleanupInterval time.Duration
	CleanOnStart    bool
	PipeTimeout     time.Duration
}

// Load parses configuration with precedence: CLI flags > env vars > defaults.
func Load(args []string) (*Config, error) {
	cfg := &Config{
		Addr:            envString("DROP_ADDR", ":8080"),
		TLSCert:         envString("DROP_TLS_CERT", ""),
		TLSKey:          envString("DROP_TLS_KEY", ""),
		PublicURL:       strings.TrimRight(envString("DROP_PUBLIC_URL", ""), "/"),
		DataDir:         envString("DROP_DATA_DIR", "./data/tmp"),
		MaxFileSize:     DefaultMaxFileSize,
		MaxStorage:      DefaultMaxStorage,
		DefaultTTL:      DefaultTTL,
		MaxTTL:          DefaultMaxTTL,
		CleanupInterval: DefaultCleanupInt,
		CleanOnStart:    envBool("DROP_CLEAN_ON_START", true),
		PipeTimeout:     DefaultPipeTimeout,
	}

	var err error
	if v := strings.TrimSpace(os.Getenv("DROP_MAX_FILE_SIZE")); v != "" {
		cfg.MaxFileSize, err = ParseBytes(v)
		if err != nil {
			return nil, fmt.Errorf("invalid DROP_MAX_FILE_SIZE %q: %w", v, err)
		}
	}
	if v := strings.TrimSpace(os.Getenv("DROP_MAX_STORAGE")); v != "" {
		cfg.MaxStorage, err = ParseBytes(v)
		if err != nil {
			return nil, fmt.Errorf("invalid DROP_MAX_STORAGE %q: %w", v, err)
		}
	}
	if v := strings.TrimSpace(os.Getenv("DROP_DEFAULT_TTL")); v != "" {
		cfg.DefaultTTL, err = time.ParseDuration(v)
		if err != nil {
			return nil, fmt.Errorf("invalid DROP_DEFAULT_TTL %q: %w", v, err)
		}
	}
	if v := strings.TrimSpace(os.Getenv("DROP_MAX_TTL")); v != "" {
		cfg.MaxTTL, err = time.ParseDuration(v)
		if err != nil {
			return nil, fmt.Errorf("invalid DROP_MAX_TTL %q: %w", v, err)
		}
	}
	if v := strings.TrimSpace(os.Getenv("DROP_CLEANUP_INTERVAL")); v != "" {
		cfg.CleanupInterval, err = time.ParseDuration(v)
		if err != nil {
			return nil, fmt.Errorf("invalid DROP_CLEANUP_INTERVAL %q: %w", v, err)
		}
	}
	if v := strings.TrimSpace(os.Getenv("DROP_PIPE_TIMEOUT")); v != "" {
		cfg.PipeTimeout, err = time.ParseDuration(v)
		if err != nil {
			return nil, fmt.Errorf("invalid DROP_PIPE_TIMEOUT %q: %w", v, err)
		}
	}

	fs := flag.NewFlagSet("drop", flag.ContinueOnError)
	maxFileStr := ""
	maxStorageStr := ""
	defaultTTLStr := ""
	maxTTLStr := ""
	cleanupStr := ""
	pipeTimeoutStr := ""

	fs.StringVar(&cfg.Addr, "addr", cfg.Addr, "HTTP/HTTPS listen address (e.g. :8080)")
	fs.StringVar(&cfg.TLSCert, "tls-cert", cfg.TLSCert, "Path to TLS certificate PEM file")
	fs.StringVar(&cfg.TLSKey, "tls-key", cfg.TLSKey, "Path to TLS private key PEM file")
	fs.StringVar(&cfg.PublicURL, "public-url", cfg.PublicURL, "Optional public base URL for QR codes")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "Directory for temporary uploaded files")
	fs.StringVar(&maxFileStr, "max-file-size", "", "Maximum single file size (e.g. 5GB, 500MB, 0 for unlimited)")
	fs.StringVar(&maxStorageStr, "max-storage", "", "Maximum total temporary storage size (e.g. 10GB)")
	fs.StringVar(&defaultTTLStr, "default-ttl", "", "Default item expiration duration (e.g. 30m)")
	fs.StringVar(&maxTTLStr, "max-ttl", "", "Maximum allowed item expiration duration (e.g. 24h)")
	fs.StringVar(&cleanupStr, "cleanup-interval", "", "Background cleanup interval (e.g. 15s)")
	fs.BoolVar(&cfg.CleanOnStart, "clean-on-start", cfg.CleanOnStart, "Clean leftover temporary files on startup")
	fs.StringVar(&pipeTimeoutStr, "pipe-timeout", "", "Timeout waiting for peer to accept direct pipe transfer")

	if err := fs.Parse(args); err != nil {
		return nil, err
	}

	cfg.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/")

	if maxFileStr != "" {
		cfg.MaxFileSize, err = ParseBytes(maxFileStr)
		if err != nil {
			return nil, fmt.Errorf("invalid -max-file-size %q: %w", maxFileStr, err)
		}
	}
	if maxStorageStr != "" {
		cfg.MaxStorage, err = ParseBytes(maxStorageStr)
		if err != nil {
			return nil, fmt.Errorf("invalid -max-storage %q: %w", maxStorageStr, err)
		}
	}
	if defaultTTLStr != "" {
		cfg.DefaultTTL, err = time.ParseDuration(defaultTTLStr)
		if err != nil {
			return nil, fmt.Errorf("invalid -default-ttl %q: %w", defaultTTLStr, err)
		}
	}
	if maxTTLStr != "" {
		cfg.MaxTTL, err = time.ParseDuration(maxTTLStr)
		if err != nil {
			return nil, fmt.Errorf("invalid -max-ttl %q: %w", maxTTLStr, err)
		}
	}
	if cleanupStr != "" {
		cfg.CleanupInterval, err = time.ParseDuration(cleanupStr)
		if err != nil {
			return nil, fmt.Errorf("invalid -cleanup-interval %q: %w", cleanupStr, err)
		}
	}
	if pipeTimeoutStr != "" {
		cfg.PipeTimeout, err = time.ParseDuration(pipeTimeoutStr)
		if err != nil {
			return nil, fmt.Errorf("invalid -pipe-timeout %q: %w", pipeTimeoutStr, err)
		}
	}

	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return cfg, nil
}

// Validate ensures configuration values are consistent and safe.
func (c *Config) Validate() error {
	if strings.TrimSpace(c.Addr) == "" {
		return errors.New("listen address cannot be empty")
	}
	if (c.TLSCert != "" && c.TLSKey == "") || (c.TLSCert == "" && c.TLSKey != "") {
		return errors.New("both tls-cert and tls-key must be set together")
	}
	if strings.TrimSpace(c.DataDir) == "" {
		return errors.New("data-dir cannot be empty")
	}
	if c.MaxFileSize < 0 {
		return errors.New("max-file-size must be >= 0")
	}
	if c.MaxStorage <= 0 {
		return errors.New("max-storage must be > 0")
	}
	if c.DefaultTTL < time.Minute {
		return errors.New("default-ttl must be >= 1m")
	}
	if c.MaxTTL < c.DefaultTTL {
		return errors.New("max-ttl must be >= default-ttl")
	}
	if c.CleanupInterval < time.Second {
		return errors.New("cleanup-interval must be >= 1s")
	}
	if c.PipeTimeout < 5*time.Second {
		return errors.New("pipe-timeout must be >= 5s")
	}
	return nil
}

// HasTLS returns true when built-in HTTPS is configured.
func (c *Config) HasTLS() bool {
	return c.TLSCert != "" && c.TLSKey != ""
}

// ParseBytes parses byte sizes like "5GB", "512MB", "10GiB", "0", or raw integers.
func ParseBytes(s string) (int64, error) {
	raw := strings.TrimSpace(strings.ToUpper(s))
	if raw == "" {
		return 0, errors.New("empty byte size")
	}
	if raw == "0" {
		return 0, nil
	}

	units := []struct {
		suffix string
		mult   int64
	}{
		{"TIB", 1 << 40},
		{"TB", 1 << 40},
		{"GIB", 1 << 30},
		{"GB", 1 << 30},
		{"MIB", 1 << 20},
		{"MB", 1 << 20},
		{"KIB", 1 << 10},
		{"KB", 1 << 10},
		{"B", 1},
	}

	for _, u := range units {
		if strings.HasSuffix(raw, u.suffix) {
			numPart := strings.TrimSpace(strings.TrimSuffix(raw, u.suffix))
			val, err := strconv.ParseFloat(numPart, 64)
			if err != nil || math.IsNaN(val) || math.IsInf(val, 0) || val < 0 {
				return 0, fmt.Errorf("invalid number %q", numPart)
			}
			if val > float64(math.MaxInt64)/float64(u.mult) {
				return 0, fmt.Errorf("byte size %q overflows int64", s)
			}
			return int64(val * float64(u.mult)), nil
		}
	}

	val, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || val < 0 {
		return 0, fmt.Errorf("invalid byte value %q", s)
	}
	return val, nil
}

func envString(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return fallback
	}
	return parsed
}

