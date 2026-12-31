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

			// Verify HEAD probe returns metadata headers without consuming the pipe session
			headResp, err := httpClient.Head(ts.URL + offerEv.DownloadURL)
			if err != nil {
				t.Fatalf("HEAD pipe failed: %v", err)
			}
			_ = headResp.Body.Close()
			if headResp.StatusCode != http.StatusOK {
				t.Fatalf("expected 200 on HEAD pipe, got %d", headResp.StatusCode)
			}
			if headResp.ContentLength != int64(len(pipePayload)) {
				t.Fatalf("expected HEAD Content-Length=%d, got %d", len(pipePayload), headResp.ContentLength)
			}
			if headResp.Header.Get("Content-Disposition") == "" {
				t.Fatalf("expected HEAD Content-Disposition header")
			}

			// Invalid token on HEAD must return 403
			badHeadResp, err := httpClient.Head(ts.URL + strings.Split(offerEv.DownloadURL, "?")[0] + "?token=invalid")
			if err != nil {
				t.Fatalf("HEAD pipe bad token request failed: %v", err)
			}
			_ = badHeadResp.Body.Close()
			if badHeadResp.StatusCode != http.StatusForbidden {
				t.Fatalf("expected 403 on bad HEAD token, got %d", badHeadResp.StatusCode)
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

func TestMultiTargetBroadcastAndConcurrentPipes(t *testing.T) {
	cfg := newTestConfig(t)
	srv, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	httpClient := ts.Client()

	// 4 peers in the same lobby: A sends to B & C only; D must see nothing.
	wsA, peerA := dialWS(t, ts.URL, false, "room=lobby&name=Sender")
	defer func() { _ = wsA.Close() }()
	wsB, peerB := dialWS(t, ts.URL, false, "room=lobby&name=张三")
	defer func() { _ = wsB.Close() }()
	wsC, peerC := dialWS(t, ts.URL, false, "room=lobby&name=李四")
	defer func() { _ = wsC.Close() }()
	wsD, peerD := dialWS(t, ts.URL, false, "room=lobby&name=路人丁")
	defer func() { _ = wsD.Close() }()

	// Drain initial join frames on D so we can verify D receives NO item_added later.
	waitForEvent(t, wsA, "peer_joined")

	// 1. Multi-target temporary file upload (1 upload, 1 stored copy, only B & C + A visible)
	fileData := []byte("confidential-for-B-and-C-only")
	var bodyBuf bytes.Buffer
	mw := multipart.NewWriter(&bodyBuf)
	part, _ := mw.CreateFormFile("file", "group-doc.txt")
	_, _ = part.Write(fileData)
	_ = mw.Close()

	req, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/files?room=lobby&senderId="+peerA+"&targetPeerIds="+peerB+","+peerC+"&maxDownloads=2",
		&bodyBuf,
	)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	resp, err := httpClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("multi-target upload failed: err=%v resp=%v", err, resp)
	}
	var item struct {
		ID              string   `json:"id"`
		TargetPeerIDs   []string `json:"targetPeerIds"`
		TargetPeerNames []string `json:"targetPeerNames"`
		DownloadURL     string   `json:"downloadUrl"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&item); err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if len(item.TargetPeerIDs) != 2 || len(item.TargetPeerNames) != 2 {
		t.Fatalf("expected 2 target peers, got ids=%v names=%v", item.TargetPeerIDs, item.TargetPeerNames)
	}

	waitForEvent(t, wsB, "item_added")
	waitForEvent(t, wsC, "item_added")

	// Verify REST listing isolation for D
	dListResp, err := httpClient.Get(ts.URL + "/api/rooms/lobby/items?peerId=" + peerD)
	if err != nil {
		t.Fatal(err)
	}
	var dList struct {
		Items []any `json:"items"`
	}
	_ = json.NewDecoder(dListResp.Body).Decode(&dList)
	_ = dListResp.Body.Close()
	if len(dList.Items) != 0 {
		t.Fatalf("unselected peer D must see 0 items, got %d", len(dList.Items))
	}

	// Verify D received no item_added over WS within a short window
	_ = wsD.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	for {
		_, data, err := wsD.ReadMessage()
		if err != nil {
			break // timeout expected
		}
		var f wsFrame
		if json.Unmarshal(data, &f) == nil && f.Type == "item_added" {
			t.Fatalf("unselected peer D must not receive item_added over WS")
		}
	}

	// 2. Multi-target pure text
	txtBody, _ := json.Marshal(map[string]any{
		"room":          "lobby",
		"senderId":      peerA,
		"targetPeerIds": []string{peerB, peerC},
		"content":       "only for B and C",
	})
	txtResp, err := httpClient.Post(ts.URL+"/api/texts", "application/json", bytes.NewReader(txtBody))
	if err != nil || txtResp.StatusCode != http.StatusCreated {
		t.Fatalf("multi-target text failed: %v", err)
	}
	_ = txtResp.Body.Close()
	waitForEvent(t, wsB, "item_added")
	waitForEvent(t, wsC, "item_added")

	// 3. Concurrent independent zero-disk pipes from A to both B and C simultaneously
	payloadB := make([]byte, 256*1024+13)
	payloadC := make([]byte, 256*1024+29)
	_, _ = rand.Read(payloadB)
	_, _ = rand.Read(payloadC)
	sumB := sha256.Sum256(payloadB)
	sumC := sha256.Sum256(payloadC)

	createOffer := func(target string, name string, size int) string {
		b, _ := json.Marshal(map[string]any{
			"room":         "lobby",
			"senderId":     peerA,
			"targetPeerId": target,
			"fileName":     name,
			"fileSize":     size,
		})
		r, err := httpClient.Post(ts.URL+"/api/pipes", "application/json", bytes.NewReader(b))
		if err != nil || r.StatusCode != http.StatusCreated {
			t.Fatalf("create pipe for %s failed: %v", target, err)
		}
		var out struct {
			Pipe struct {
				ID string `json:"id"`
			} `json:"pipe"`
		}
		_ = json.NewDecoder(r.Body).Decode(&out)
		_ = r.Body.Close()
		return out.Pipe.ID
	}

	pipeIDB := createOffer(peerB, "b.bin", len(payloadB))
	pipeIDC := createOffer(peerC, "c.bin", len(payloadC))

	var evB, evC struct {
		DownloadURL string `json:"downloadUrl"`
	}
	_ = json.Unmarshal(waitForEvent(t, wsB, "pipe_offer"), &evB)
	_ = json.Unmarshal(waitForEvent(t, wsC, "pipe_offer"), &evC)

	dlBCh := make(chan []byte, 1)
	dlCCh := make(chan []byte, 1)
	go func() {
		r, err := httpClient.Get(ts.URL + evB.DownloadURL)
		if err != nil {
			t.Errorf("dl B failed: %v", err)
			return
		}
		defer func() { _ = r.Body.Close() }()
		b, _ := io.ReadAll(r.Body)
		dlBCh <- b
	}()
	go func() {
		r, err := httpClient.Get(ts.URL + evC.DownloadURL)
		if err != nil {
			t.Errorf("dl C failed: %v", err)
			return
		}
		defer func() { _ = r.Body.Close() }()
		b, _ := io.ReadAll(r.Body)
		dlCCh <- b
	}()

	// Collect both pipe_ready frames on A and stream both payloads concurrently
	readyURLs := make(map[string]string)
	for len(readyURLs) < 2 {
		raw := waitForEvent(t, wsA, "pipe_ready")
		var rEv struct {
			ID        string `json:"id"`
			UploadURL string `json:"uploadUrl"`
		}
		_ = json.Unmarshal(raw, &rEv)
		readyURLs[rEv.ID] = rEv.UploadURL
	}

	errCh := make(chan error, 2)
	go func() {
		req, _ := http.NewRequest(http.MethodPut, ts.URL+readyURLs[pipeIDB], bytes.NewReader(payloadB))
		r, err := httpClient.Do(req)
		if err == nil {
			_ = r.Body.Close()
		}
		errCh <- err
	}()
	go func() {
		req, _ := http.NewRequest(http.MethodPut, ts.URL+readyURLs[pipeIDC], bytes.NewReader(payloadC))
		r, err := httpClient.Do(req)
		if err == nil {
			_ = r.Body.Close()
		}
		errCh <- err
	}()

	for i := 0; i < 2; i++ {
		if err := <-errCh; err != nil {
			t.Fatalf("concurrent pipe upload failed: %v", err)
		}
	}
	if sha256.Sum256(<-dlBCh) != sumB {
		t.Fatalf("pipe B SHA256 mismatch")
	}
	if sha256.Sum256(<-dlCCh) != sumC {
		t.Fatalf("pipe C SHA256 mismatch")
	}
}

func TestWSPeerIDReuseOnReconnect(t *testing.T) {
	cfg := newTestConfig(t)
	srv, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. Connect with preferred peerId -> server honors it
	wantedID := "p_aabbccddeeff0011"
	ws1, gotID1 := dialWS(t, ts.URL, false, "room=lobby&name=Phone&deviceType=mobile&peerId="+wantedID)
	if gotID1 != wantedID {
		_ = ws1.Close()
		t.Fatalf("expected peerId %s, got %s", wantedID, gotID1)
	}

	// 2. Concurrent second tab requesting the same active peerId must NOT hijack it
	wsDup, gotDupID := dialWS(t, ts.URL, false, "room=lobby&name=Phone2&deviceType=mobile&peerId="+wantedID)
	defer func() { _ = wsDup.Close() }()
	if gotDupID == wantedID {
		t.Fatalf("duplicate live connection must receive a fresh peerId, got %s", gotDupID)
	}

	// 3. Close ws1, wait briefly for Unregister, reconnect with same peerId -> reused!
	_ = ws1.Close()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if _, online := srv.hub.GetPeer(wantedID); !online {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	ws2, gotID2 := dialWS(t, ts.URL, false, "room=lobby&name=Phone&deviceType=mobile&peerId="+wantedID)
	defer func() { _ = ws2.Close() }()
	if gotID2 != wantedID {
		t.Fatalf("expected reconnected peerId %s to be reused, got %s", wantedID, gotID2)
	}
}

func TestPrivatePickupCodeAndDeleteOwnership(t *testing.T) {
	cfg := newTestConfig(t)
	srv, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	httpClient := ts.Client()

	wsOwner, ownerID := dialWS(t, ts.URL, false, "room=lobby&name=Owner")
	defer func() { _ = wsOwner.Close() }()
	wsOther, otherID := dialWS(t, ts.URL, false, "room=lobby&name=Stranger")
	defer func() { _ = wsOther.Close() }()
	waitForEvent(t, wsOwner, "peer_joined")

	// 1. Upload private code-only file with custom code "VIP99"
	payload := []byte("top-secret-locker-file")
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	p, _ := mw.CreateFormFile("file", "秘钥.txt")
	_, _ = p.Write(payload)
	_ = mw.Close()

	upReq, _ := http.NewRequest(
		http.MethodPost,
		ts.URL+"/api/files?room=lobby&senderId="+ownerID+"&visibility=code&code=vip99",
		&buf,
	)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upResp, err := httpClient.Do(upReq)
	if err != nil || upResp.StatusCode != http.StatusCreated {
		t.Fatalf("private upload failed: err=%v status=%v", err, upResp)
	}
	var created struct {
		ID          string `json:"id"`
		Code        string `json:"code"`
		Visibility  string `json:"visibility"`
		DeleteToken string `json:"deleteToken"`
	}
	_ = json.NewDecoder(upResp.Body).Decode(&created)
	_ = upResp.Body.Close()

	if created.Visibility != "code" || created.Code != "VIP99" || created.DeleteToken == "" {
		t.Fatalf("unexpected private response: %+v", created)
	}

	// Owner receives item_added (WITHOUT deleteToken leaked), stranger receives NOTHING
	ownerEv := waitForEvent(t, wsOwner, "item_added")
	if strings.Contains(string(ownerEv), created.DeleteToken) {
		t.Fatalf("WS item_added must never leak deleteToken")
	}
	_ = wsOther.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	for {
		_, data, err := wsOther.ReadMessage()
		if err != nil {
			break
		}
		var f wsFrame
		if json.Unmarshal(data, &f) == nil && f.Type == "item_added" {
			t.Fatalf("stranger must not receive item_added for private code item")
		}
	}

	// Stranger listing shows 0 items; owner listing shows 1 item
	strangerListResp, _ := httpClient.Get(ts.URL + "/api/rooms/lobby/items?peerId=" + otherID)
	var listOut struct {
		Items []any `json:"items"`
	}
	_ = json.NewDecoder(strangerListResp.Body).Decode(&listOut)
	_ = strangerListResp.Body.Close()
	if len(listOut.Items) != 0 {
		t.Fatalf("stranger room listing must be empty, got %d", len(listOut.Items))
	}

	// Stranger CAN pick up via code VIP99 and download the file
	dlResp, err := httpClient.Get(ts.URL + "/api/codes/VIP99/download")
	if err != nil || dlResp.StatusCode != http.StatusOK {
		t.Fatalf("download by code failed: err=%v resp=%v", err, dlResp)
	}
	gotBytes, _ := io.ReadAll(dlResp.Body)
	_ = dlResp.Body.Close()
	if !bytes.Equal(gotBytes, payload) {
		t.Fatalf("downloaded payload mismatch")
	}

	// Duplicate custom code returns 409 Conflict
	dupText := strings.NewReader(`{"room":"lobby","senderId":"` + otherID + `","visibility":"code","code":"VIP99","content":"hi"}`)
	dupResp, err := httpClient.Post(ts.URL+"/api/texts", "application/json", dupText)
	if err != nil || dupResp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate code, got err=%v resp=%v", err, dupResp)
	}
	_ = dupResp.Body.Close()

	// Stranger cannot delete owner's file (403 Forbidden)
	badDelReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/files/"+created.ID+"?room=lobby&peerId="+otherID, nil)
	badDelResp, err := httpClient.Do(badDelReq)
	if err != nil || badDelResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for stranger delete, got err=%v status=%v", err, badDelResp)
	}
	_ = badDelResp.Body.Close()

	// Owner CAN delete using X-Delete-Token (200 OK)
	okDelReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/files/"+created.ID+"?room=lobby", nil)
	okDelReq.Header.Set("X-Delete-Token", created.DeleteToken)
	okDelResp, err := httpClient.Do(okDelReq)
	if err != nil || okDelResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for owner token delete, got err=%v status=%v", err, okDelResp)
	}
	_ = okDelResp.Body.Close()
}

func TestRenameSyncsExistingTempItems(t *testing.T) {
	cfg := newTestConfig(t)
	srv, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	httpClient := ts.Client()

	wsA, peerA := dialWS(t, ts.URL, false, "room=lobby&name=666")
	defer func() { _ = wsA.Close() }()
	wsB, peerB := dialWS(t, ts.URL, false, "room=lobby&name=Bob")
	defer func() { _ = wsB.Close() }()
	waitForEvent(t, wsA, "peer_joined")

	// Peer A creates a text item while named "666"
	resp, err := httpClient.Post(
		ts.URL+"/api/texts",
		"application/json",
		strings.NewReader(`{"room":"lobby","senderId":"`+peerA+`","senderName":"666","targetPeerIds":["`+peerB+`"],"content":"hello"}`),
	)
	if err != nil || resp.StatusCode != http.StatusCreated {
		t.Fatalf("create text failed: err=%v resp=%v", err, resp)
	}
	var created struct {
		Code string `json:"code"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&created)
	_ = resp.Body.Close()
	waitForEvent(t, wsB, "item_added")

	// Peer A renames to "张三" and Peer B renames to "李四"
	if err := wsA.WriteJSON(map[string]any{"type": "rename", "payload": map[string]string{"displayName": "张三"}}); err != nil {
		t.Fatal(err)
	}
	waitForEvent(t, wsA, "peer_updated")
	waitForEvent(t, wsB, "peer_updated")

	if err := wsB.WriteJSON(map[string]any{"type": "rename", "payload": map[string]string{"displayName": "李四"}}); err != nil {
		t.Fatal(err)
	}
	waitForEvent(t, wsA, "peer_updated")
	waitForEvent(t, wsB, "peer_updated")

	// Lookup via pickup code and room listing must reflect BOTH updated names
	codeResp, err := httpClient.Get(ts.URL + "/api/codes/" + created.Code)
	if err != nil || codeResp.StatusCode != http.StatusOK {
		t.Fatalf("lookup failed: err=%v resp=%v", err, codeResp)
	}
	var item struct {
		SenderName      string   `json:"senderName"`
		TargetPeerNames []string `json:"targetPeerNames"`
	}
	_ = json.NewDecoder(codeResp.Body).Decode(&item)
	_ = codeResp.Body.Close()
	if item.SenderName != "张三" || len(item.TargetPeerNames) != 1 || item.TargetPeerNames[0] != "李四" {
		t.Fatalf("expected synced names sender=张三 target=[李四], got %+v", item)
	}
}

