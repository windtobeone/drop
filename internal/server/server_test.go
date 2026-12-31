package server

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"drop/internal/config"

	"github.com/gorilla/websocket"
)

type wsFrame struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

func newTestConfig(t *testing.T) *config.Config {
	t.Helper()
	return &config.Config{
		Addr:            ":8080",
		DataDir:         t.TempDir(),
		MaxFileSize:     50 << 20,
		MaxStorage:      100 << 20,
		DefaultTTL:      30 * time.Minute,
		MaxTTL:          24 * time.Hour,
		CleanupInterval: 5 * time.Second,
		CleanOnStart:    true,
		PipeTimeout:     10 * time.Second,
	}
}

func dialWS(t *testing.T, baseURL string, tlsInsecure bool, query string) (*websocket.Conn, string) {
	t.Helper()
	wsURL := strings.Replace(baseURL, "http://", "ws://", 1)
	wsURL = strings.Replace(wsURL, "https://", "wss://", 1)
	wsURL += "/api/ws?" + query

	dialer := websocket.Dialer{}
	if tlsInsecure {
		dialer.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	conn, _, err := dialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("WS dial %s failed: %v", wsURL, err)
	}

	frame := readWSFrame(t, conn)
	if frame.Type != "welcome" {
		t.Fatalf("expected welcome frame, got %s", frame.Type)
	}
	var welcome struct {
		Self struct {
			ID string `json:"id"`
		} `json:"self"`
	}
	if err := json.Unmarshal(frame.Payload, &welcome); err != nil {
		t.Fatalf("decode welcome: %v", err)
	}
	return conn, welcome.Self.ID
}

func readWSFrame(t *testing.T, conn *websocket.Conn) wsFrame {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_, data, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("WS read error: %v", err)
	}
	var f wsFrame
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatalf("WS unmarshal error: %v", err)
	}
	return f
}

func waitForEvent(t *testing.T, conn *websocket.Conn, wantType string) json.RawMessage {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		f := readWSFrame(t, conn)
		if f.Type == wantType {
			return f.Payload
		}
	}
	t.Fatalf("timed out waiting for WS event %q", wantType)
	return nil
}

func TestEndToEndHTTPAndHTTPS(t *testing.T) {
	for _, useTLS := range []bool{false, true} {
		name := "HTTP"
		if useTLS {
			name = "HTTPS"
		}
		t.Run(name, func(t *testing.T) {
			cfg := newTestConfig(t)
			srv, err := New(cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer srv.Close()

			var ts *httptest.Server
			var httpClient *http.Client
			if useTLS {
				ts = httptest.NewTLSServer(srv.Handler())
				httpClient = ts.Client()
			} else {
				ts = httptest.NewServer(srv.Handler())
				httpClient = ts.Client()
			}
			defer ts.Close()

			// 1. Health & Info
			resp, err := httpClient.Get(ts.URL + "/api/info")
			if err != nil || resp.StatusCode != http.StatusOK {
				t.Fatalf("GET /api/info failed: %v", err)
			}
			_ = resp.Body.Close()

			// 2. Connect two peers in lobby and one isolated peer in room-x
			wsA, peerA := dialWS(t, ts.URL, useTLS, "room=lobby&name=MacBook")
			defer func() { _ = wsA.Close() }()
			wsB, peerB := dialWS(t, ts.URL, useTLS, "room=lobby&name=iPhone")
			defer func() { _ = wsB.Close() }()
			wsOther, _ := dialWS(t, ts.URL, useTLS, "room=secret-room&name=Other")
			defer func() { _ = wsOther.Close() }()

			// peerA should see peerB join
			waitForEvent(t, wsA, "peer_joined")

			// 3. Temp mode: multipart upload with burn-after-1-download + Range resume test
			fileData := bytes.Repeat([]byte("DropLAN-0123456789"), 2048) // 36,864 bytes
			var bodyBuf bytes.Buffer
			mw := multipart.NewWriter(&bodyBuf)
			part, err := mw.CreateFormFile("file", "测试文档.bin")
			if err != nil {
				t.Fatal(err)
			}
			_, _ = part.Write(fileData)
			_ = mw.Close()

			uploadReq, _ := http.NewRequest(http.MethodPost,
				ts.URL+"/api/files?room=lobby&senderId="+peerA+"&maxDownloads=1",
				&bodyBuf)
			uploadReq.Header.Set("Content-Type", mw.FormDataContentType())
			upResp, err := httpClient.Do(uploadReq)
			if err != nil || upResp.StatusCode != http.StatusCreated {
				t.Fatalf("upload failed: err=%v status=%v", err, upResp)
			}
			var uploaded struct {
				ID          string `json:"id"`
				Code        string `json:"code"`
				DownloadURL string `json:"downloadUrl"`
			}
			if err := json.NewDecoder(upResp.Body).Decode(&uploaded); err != nil {
				t.Fatal(err)
			}
			_ = upResp.Body.Close()

			// peerB receives item_added over WS
			waitForEvent(t, wsB, "item_added")

			// Lookup via pickup code
			codeResp, err := httpClient.Get(ts.URL + "/api/codes/" + uploaded.Code)
			if err != nil || codeResp.StatusCode != http.StatusOK {
				t.Fatalf("lookup code failed: %v", err)
			}
			_ = codeResp.Body.Close()

			// Partial first-half Range request must NOT burn the file yet
			r1Req, _ := http.NewRequest(http.MethodGet, ts.URL+uploaded.DownloadURL, nil)
			r1Req.Header.Set("Range", "bytes=0-1023")
			r1Resp, err := httpClient.Do(r1Req)
			if err != nil || r1Resp.StatusCode != http.StatusPartialContent {
				t.Fatalf("range 1 failed: err=%v status=%d", err, r1Resp.StatusCode)
			}
			chunk1, _ := io.ReadAll(r1Resp.Body)
			_ = r1Resp.Body.Close()
			if !bytes.Equal(chunk1, fileData[:1024]) {
				t.Fatalf("range 1 bytes mismatch")
			}

			// Final-range request completes the file and burns it
			r2Req, _ := http.NewRequest(http.MethodGet, ts.URL+uploaded.DownloadURL, nil)
			r2Req.Header.Set("Range", "bytes=1024-")
			r2Resp, err := httpClient.Do(r2Req)
			if err != nil || r2Resp.StatusCode != http.StatusPartialContent {
				t.Fatalf("range 2 failed: err=%v status=%d", err, r2Resp.StatusCode)
			}
			chunk2, _ := io.ReadAll(r2Resp.Body)
			_ = r2Resp.Body.Close()
			if !bytes.Equal(chunk2, fileData[1024:]) {
				t.Fatalf("range 2 bytes mismatch")
			}

			waitForEvent(t, wsB, "item_removed")

			// Subsequent download must 404
			afterResp, err := httpClient.Get(ts.URL + uploaded.DownloadURL)
			if err != nil {
				t.Fatal(err)
			}
			_ = afterResp.Body.Close()
			if afterResp.StatusCode != http.StatusNotFound {
				t.Fatalf("expected 404 after burn, got %d", afterResp.StatusCode)
			}

			// 4. Text snippet test
			txtBody := strings.NewReader(`{"room":"lobby","senderId":"` + peerA + `","content":"hello lan text"}`)
			txtResp, err := httpClient.Post(ts.URL+"/api/texts", "application/json", txtBody)
			if err != nil || txtResp.StatusCode != http.StatusCreated {
				t.Fatalf("create text failed: %v", err)
			}
			_ = txtResp.Body.Close()
			waitForEvent(t, wsB, "item_added")

			// Verify secret-room peer received zero lobby items
			roomItemsResp, err := httpClient.Get(ts.URL + "/api/rooms/secret-room/items")
			if err != nil {
				t.Fatal(err)
			}
			var roomItems struct {
				Items []any `json:"items"`
			}
			_ = json.NewDecoder(roomItemsResp.Body).Decode(&roomItems)
			_ = roomItemsResp.Body.Close()
			if len(roomItems.Items) != 0 {
				t.Fatalf("room isolation broken: secret-room got %d items", len(roomItems.Items))
			}

			// 5. Zero-disk Pipe mode full end-to-end flow over HTTP/HTTPS + WS
			pipePayload := make([]byte, 512*1024+77)
			_, _ = rand.Read(pipePayload)
			wantSum := sha256.Sum256(pipePayload)

			offerReqBody, _ := json.Marshal(map[string]any{
				"room":         "lobby",
				"senderId":     peerA,
				"targetPeerId": peerB,
				"fileName":     "zero-disk.bin",
				"fileSize":     len(pipePayload),
				"mimeType":     "application/octet-stream",
			})
			offerResp, err := httpClient.Post(ts.URL+"/api/pipes", "application/json", bytes.NewReader(offerReqBody))
			if err != nil || offerResp.StatusCode != http.StatusCreated {
				t.Fatalf("create pipe failed: %v", err)
			}
			_ = offerResp.Body.Close()

			// peerB receives pipe_offer with downloadUrl
			offerRaw := waitForEvent(t, wsB, "pipe_offer")
			var offerEv struct {
				DownloadURL string `json:"downloadUrl"`
			}
			if err := json.Unmarshal(offerRaw, &offerEv); err != nil {
				t.Fatal(err)
			}

			// peerB starts HTTP GET download concurrently
			dlResultCh := make(chan []byte, 1)
			dlErrCh := make(chan error, 1)
			go func() {
				r, err := httpClient.Get(ts.URL + offerEv.DownloadURL)
				if err != nil {
					dlErrCh <- err
					return
				}
				defer func() { _ = r.Body.Close() }()
				b, err := io.ReadAll(r.Body)
				if err != nil {
					dlErrCh <- err
					return
				}
				dlResultCh <- b
			}()

			// peerA receives pipe_ready with uploadUrl
			readyRaw := waitForEvent(t, wsA, "pipe_ready")
			var readyEv struct {
				UploadURL string `json:"uploadUrl"`
			}
			if err := json.Unmarshal(readyRaw, &readyEv); err != nil {
				t.Fatal(err)
			}

			// peerA streams PUT upload
			putReq, _ := http.NewRequest(http.MethodPut, ts.URL+readyEv.UploadURL, bytes.NewReader(pipePayload))
			putResp, err := httpClient.Do(putReq)
			if err != nil || putResp.StatusCode != http.StatusOK {
				t.Fatalf("pipe upload failed: err=%v resp=%v", err, putResp)
			}
			_ = putResp.Body.Close()

			select {
			case err := <-dlErrCh:
				t.Fatalf("pipe download error: %v", err)
			case got := <-dlResultCh:
				if sha256.Sum256(got) != wantSum {
					t.Fatalf("pipe downloaded SHA-256 mismatch")
				}
			case <-time.After(5 * time.Second):
				t.Fatal("timed out waiting for pipe download")
			}

			waitForEvent(t, wsA, "pipe_completed")
			waitForEvent(t, wsB, "pipe_completed")
		})
	}
}

