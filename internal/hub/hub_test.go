package hub

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestHubConcurrentBroadcastAndUnregisterRaceFree(t *testing.T) {
	h := NewHub()
	upgrader := websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		client, _, err := h.Register(conn, "lobby", "", "desktop", r.UserAgent(), "", "", "127.0.0.1",
			func(self PeerInfo, peerToken string, peers []PeerInfo) any {
				return map[string]any{"self": self, "peerToken": peerToken, "peers": peers}
			})
		if err != nil {
			_ = conn.Close()
			return
		}
		h.StartClient(client)
	}))
	defer ts.Close()
	defer h.CloseAll()

	wsURL := strings.Replace(ts.URL, "http://", "ws://", 1)

	var wg sync.WaitGroup
	// Concurrent broadcasters spamming room and global broadcasts while peers connect/disconnect rapidly.
	stopCh := make(chan struct{})
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stopCh:
					return
				default:
					h.BroadcastRoom("lobby", "storage_updated", map[string]int{"used": 1, "max": 10}, "")
					h.BroadcastAll("storage_updated", map[string]int{"used": 2, "max": 10})
				}
			}
		}()
	}

	var peerWG sync.WaitGroup
	for i := 0; i < 20; i++ {
		peerWG.Add(1)
		go func() {
			defer peerWG.Done()
			c, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
			if err != nil {
				return
			}
			_ = c.SetReadDeadline(time.Now().Add(time.Second))
			// Verify welcome is ALWAYS frame #1 even under heavy concurrent broadcast storm.
			_, data, err := c.ReadMessage()
			if err == nil && !strings.Contains(string(data), `"type":"welcome"`) {
				t.Errorf("expected frame #1 to be welcome, got %s", string(data))
			}
			time.Sleep(5 * time.Millisecond)
			_ = c.Close()
		}()
	}
	peerWG.Wait()
	close(stopCh)
	wg.Wait()
}

func TestHubNamingAndPeerIDSanitization(t *testing.T) {
	if got := NormalizeRoom("  Team_01!@#  "); got != "team_01" {
		t.Fatalf("unexpected room: %q", got)
	}
	if got := NormalizeRoom("a"); got != "lobby" {
		t.Fatalf("short room should fallback to lobby, got %q", got)
	}
	if got := SanitizePeerID("p_0123456789abcdef"); got != "p_0123456789abcdef" {
		t.Fatalf("valid peer id rejected: %q", got)
	}
	if got := SanitizePeerID("p_short"); got != "" {
		t.Fatalf("invalid short peer id accepted: %q", got)
	}
	if got := SanitizePeerID("p_ZZZZZZZZZZZZZZ"); got != "" {
		t.Fatalf("non-hex peer id accepted: %q", got)
	}
	dtype, label := ParseDeviceFromUA("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", "")
	if dtype != "mobile" || !strings.Contains(label, "iOS") {
		t.Fatalf("unexpected UA parse: %s / %s", dtype, label)
	}
	if tok := GeneratePeerToken(); len(tok) != 64 {
		t.Fatalf("expected 64-hex (256-bit) peer token, got len=%d", len(tok))
	}
}
