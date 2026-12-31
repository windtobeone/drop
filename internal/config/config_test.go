package config

import (
	"testing"
	"time"
)

func TestParseBytesValidAndEdgeCases(t *testing.T) {
	cases := []struct {
		in   string
		want int64
	}{
		{"0", 0},
		{"512B", 512},
		{"10KB", 10 << 10},
		{"500MB", 500 << 20},
		{"5GB", 5 << 30},
		{"1.5GB", int64(1.5 * float64(1<<30))},
		{"1024", 1024},
	}
	for _, tc := range cases {
		got, err := ParseBytes(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ParseBytes(%q) = (%d, %v), want (%d, nil)", tc.in, got, err, tc.want)
		}
	}

	invalid := []string{"", "-1GB", "NaNGB", "InfGB", "+InfMB", "1e12TB", "abc", "-5"}
	for _, bad := range invalid {
		if got, err := ParseBytes(bad); err == nil {
			t.Fatalf("ParseBytes(%q) unexpectedly succeeded with %d", bad, got)
		}
	}
}

func TestConfigLoadPrecedenceAndValidation(t *testing.T) {
	t.Setenv("DROP_ADDR", ":9000")
	t.Setenv("DROP_MAX_STORAGE", "2GB")
	t.Setenv("DROP_DEFAULT_TTL", "15m")

	cfg, err := Load([]string{"-addr", ":9090", "-max-file-size", "1GB"})
	if err != nil {
		t.Fatalf("Load failed: %v", err)
	}
	if cfg.Addr != ":9090" {
		t.Fatalf("CLI flag should override env, got addr=%s", cfg.Addr)
	}
	if cfg.MaxFileSize != 1<<30 || cfg.MaxStorage != 2<<30 || cfg.DefaultTTL != 15*time.Minute {
		t.Fatalf("unexpected loaded config: %+v", cfg)
	}

	// Only cert without key must fail Validate
	if _, err := Load([]string{"-tls-cert", "/tmp/cert.pem"}); err == nil {
		t.Fatalf("expected validation error when tls-cert set without tls-key")
	}
}
