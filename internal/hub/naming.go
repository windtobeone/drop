package hub

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"math/big"
	"strings"
)

var adjectives = []string{
	"青空", "微风", "星辰", "银色", "琥珀", "松影", "晨曦", "静谧",
	"浅蓝", "云端", "月光", "珊瑚", "极光", "清泉", "流云", "翠微",
	"晴朗", "柔光", "海盐", "竹影", "霜叶", "碧波",
}

var nouns = []string{
	"海豚", "狐狸", "雨燕", "鲸鱼", "白鹭", "飞鱼", "灯塔", "帆船",
	"风铃", "纸鹤", "星舟", "云雀", "松鼠", "鹿鸣", "海鸥", "信鸽",
	"翠鸟", "天鹅", "极燕", "风筝",
}

// GeneratePeerID returns a random unique peer identifier.
func GeneratePeerID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand failed generating peer id: %v", err))
	}
	return "p_" + hex.EncodeToString(b[:])
}

// GeneratePeerToken returns a 256-bit cryptographically random session token for a peer.
func GeneratePeerToken() string {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(fmt.Sprintf("crypto/rand failed generating peer token: %v", err))
	}
	return hex.EncodeToString(b[:])
}

// SanitizePeerID validates an optional client-requested peer ID (format: p_<12..32 lowercase hex>).
func SanitizePeerID(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if !strings.HasPrefix(s, "p_") {
		return ""
	}
	hexPart := s[2:]
	if len(hexPart) < 12 || len(hexPart) > 32 {
		return ""
	}
	for _, r := range hexPart {
		if !((r >= '0' && r <= '9') || (r >= 'a' && r <= 'f')) {
			return ""
		}
	}
	return s
}

// GenerateDisplayName returns a friendly Chinese LAN device alias.
func GenerateDisplayName() string {
	a := randomIndex(len(adjectives))
	n := randomIndex(len(nouns))
	return adjectives[a] + nouns[n]
}

// NormalizeRoom sanitizes a room identifier into lowercase [a-z0-9-_] (2..32 chars).
func NormalizeRoom(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return "lobby"
	}
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
			if b.Len() >= 32 {
				break
			}
		}
	}
	out := b.String()
	if len(out) < 2 {
		return "lobby"
	}
	return out
}

// SanitizeDisplayName trims and bounds user-supplied peer names.
func SanitizeDisplayName(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, s)
	runes := []rune(s)
	if len(runes) > 32 {
		runes = runes[:32]
	}
	return strings.TrimSpace(string(runes))
}

// ParseDeviceFromUA extracts deviceType ("desktop"|"mobile"|"tablet") and human-readable deviceLabel.
func ParseDeviceFromUA(ua, hintType string) (string, string) {
	lower := strings.ToLower(ua)

	deviceType := "desktop"
	switch strings.ToLower(strings.TrimSpace(hintType)) {
	case "mobile", "tablet", "desktop":
		deviceType = strings.ToLower(strings.TrimSpace(hintType))
	default:
		switch {
		case strings.Contains(lower, "ipad") || strings.Contains(lower, "tablet"):
			deviceType = "tablet"
		case strings.Contains(lower, "iphone") || strings.Contains(lower, "android") && strings.Contains(lower, "mobile") || strings.Contains(lower, "mobile"):
			deviceType = "mobile"
		}
	}

	osName := "Unknown OS"
	switch {
	case strings.Contains(lower, "iphone"):
		osName = "iOS"
	case strings.Contains(lower, "ipad"):
		osName = "iPadOS"
	case strings.Contains(lower, "android"):
		osName = "Android"
	case strings.Contains(lower, "mac os x") || strings.Contains(lower, "macintosh"):
		osName = "macOS"
	case strings.Contains(lower, "windows"):
		osName = "Windows"
	case strings.Contains(lower, "linux"):
		osName = "Linux"
	}

	browser := "Browser"
	switch {
	case strings.Contains(lower, "edg/") || strings.Contains(lower, "edga/") || strings.Contains(lower, "edgios/"):
		browser = "Edge"
	case strings.Contains(lower, "opr/") || strings.Contains(lower, "opera"):
		browser = "Opera"
	case strings.Contains(lower, "firefox/") || strings.Contains(lower, "fxios/"):
		browser = "Firefox"
	case strings.Contains(lower, "micromessenger"):
		browser = "WeChat"
	case strings.Contains(lower, "chrome/") || strings.Contains(lower, "crios/"):
		browser = "Chrome"
	case strings.Contains(lower, "safari/"):
		browser = "Safari"
	case strings.Contains(lower, "curl/"):
		browser = "curl"
	}

	if osName == "Unknown OS" {
		return deviceType, browser
	}
	return deviceType, fmt.Sprintf("%s · %s", browser, osName)
}

func randomIndex(max int) int {
	if max <= 1 {
		return 0
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(max)))
	if err != nil {
		return 0
	}
	return int(n.Int64())
}

