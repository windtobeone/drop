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

func dialWS(t *testing.T, baseURL string, tlsInsecure bool, query string) (*websocket.Conn, string, string) {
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
		PeerToken string `json:"peerToken"`
	}
	if err := json.Unmarshal(frame.Payload, &welcome); err != nil {
		t.Fatalf("decode welcome: %v", err)
	}
	if welcome.PeerToken == "" {
		t.Fatalf("expected non-empty welcome peerToken")
	}
	return conn, welcome.Self.ID, welcome.PeerToken
}

func postJSONWithPeer(client *http.Client, url, peerToken string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodPost, url, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if peerToken != "" {
		req.Header.Set("X-Peer-Token", peerToken)
	}
	return client.Do(req)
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
			wsA, peerA, tokenA := dialWS(t, ts.URL, useTLS, "room=lobby&name=MacBook")
			defer func() { _ = wsA.Close() }()
			wsB, peerB, _ := dialWS(t, ts.URL, useTLS, "room=lobby&name=iPhone")
			defer func() { _ = wsB.Close() }()
			wsOther, _, _ := dialWS(t, ts.URL, useTLS, "room=secret-room&name=Other")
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
			uploadReq.Header.Set("X-Peer-Token", tokenA)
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
			txtResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/texts", tokenA, txtBody)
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
			offerResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/pipes", tokenA, bytes.NewReader(offerReqBody))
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
	wsA, peerA, tokenA := dialWS(t, ts.URL, false, "room=lobby&name=Sender")
	defer func() { _ = wsA.Close() }()
	wsB, peerB, _ := dialWS(t, ts.URL, false, "room=lobby&name=张三")
	defer func() { _ = wsB.Close() }()
	wsC, peerC, _ := dialWS(t, ts.URL, false, "room=lobby&name=李四")
	defer func() { _ = wsC.Close() }()
	wsD, peerD, tokenD := dialWS(t, ts.URL, false, "room=lobby&name=路人丁")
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
	req.Header.Set("X-Peer-Token", tokenA)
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

	// Verify REST listing isolation for D (even if D tries spoofing peerB without peerB's token)
	dListReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/rooms/lobby/items?peerId="+peerD, nil)
	dListReq.Header.Set("X-Peer-Token", tokenD)
	dListResp, err := httpClient.Do(dListReq)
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
	txtResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/texts", tokenA, bytes.NewReader(txtBody))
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
		r, err := postJSONWithPeer(httpClient, ts.URL+"/api/pipes", tokenA, bytes.NewReader(b))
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

	// 1. Initial connection gets a server-assigned peerId + peerToken
	ws1, gotID1, tok1 := dialWS(t, ts.URL, false, "room=lobby&name=Phone&deviceType=mobile")

	// 2. Concurrent second tab requesting the same active peerId + token must NOT hijack it
	wsDup, gotDupID, _ := dialWS(t, ts.URL, false, "room=lobby&name=Phone2&deviceType=mobile&peerId="+gotID1+"&peerToken="+tok1)
	defer func() { _ = wsDup.Close() }()
	if gotDupID == gotID1 {
		_ = ws1.Close()
		t.Fatalf("duplicate live connection must receive a fresh peerId, got %s", gotDupID)
	}

	// 3. Close ws1, wait briefly for Unregister
	_ = ws1.Close()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if _, online := srv.hub.GetPeer(gotID1); !online {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// 4. Attacker attempting to steal gotID1 WITHOUT matching peerToken must receive a fresh ID
	wsAttacker, attackerID, _ := dialWS(t, ts.URL, false, "room=lobby&name=Evil&peerId="+gotID1+"&peerToken=wrong")
	defer func() { _ = wsAttacker.Close() }()
	if attackerID == gotID1 {
		t.Fatalf("unauthenticated attacker must not hijack peerId %s", gotID1)
	}

	// 5. Legitimate owner reconnecting with matching peerId + peerToken reuses gotID1!
	ws2, gotID2, tok2 := dialWS(t, ts.URL, false, "room=lobby&name=Phone&deviceType=mobile&peerId="+gotID1+"&peerToken="+tok1)
	defer func() { _ = ws2.Close() }()
	if gotID2 != gotID1 || tok2 != tok1 {
		t.Fatalf("expected authenticated reconnect to reuse peerId %s, got %s", gotID1, gotID2)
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

	wsOwner, ownerID, ownerToken := dialWS(t, ts.URL, false, "room=lobby&name=Owner")
	defer func() { _ = wsOwner.Close() }()
	wsOther, otherID, otherToken := dialWS(t, ts.URL, false, "room=lobby&name=Stranger")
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
	upReq.Header.Set("X-Peer-Token", ownerToken)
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

	// Stranger listing with spoofed ?peerId=<ownerID> (NO ownerToken) must see 0 items!
	spoofListResp, _ := httpClient.Get(ts.URL + "/api/rooms/lobby/items?peerId=" + ownerID)
	var listOut struct {
		Items []any `json:"items"`
	}
	_ = json.NewDecoder(spoofListResp.Body).Decode(&listOut)
	_ = spoofListResp.Body.Close()
	if len(listOut.Items) != 0 {
		t.Fatalf("spoofed peerId listing without X-Peer-Token must return 0 private items, got %d", len(listOut.Items))
	}

	// Owner listing WITH X-Peer-Token sees 1 item
	ownerListReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/rooms/lobby/items?peerId="+ownerID, nil)
	ownerListReq.Header.Set("X-Peer-Token", ownerToken)
	ownerListResp, _ := httpClient.Do(ownerListReq)
	var ownerList struct {
		Items []any `json:"items"`
	}
	_ = json.NewDecoder(ownerListResp.Body).Decode(&ownerList)
	_ = ownerListResp.Body.Close()
	if len(ownerList.Items) != 1 {
		t.Fatalf("owner with valid X-Peer-Token should see 1 private item, got %d", len(ownerList.Items))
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
	dupResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/texts", otherToken, dupText)
	if err != nil || dupResp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate code, got err=%v resp=%v", err, dupResp)
	}
	_ = dupResp.Body.Close()

	// Stranger spoofing ?peerId=<ownerID> WITHOUT ownerToken MUST receive 403 Forbidden!
	spoofDelReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/files/"+created.ID+"?room=lobby&peerId="+ownerID, nil)
	spoofDelResp, err := httpClient.Do(spoofDelReq)
	if err != nil || spoofDelResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for spoofed peerId delete, got err=%v status=%v", err, spoofDelResp)
	}
	_ = spoofDelResp.Body.Close()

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

	wsA, peerA, tokenA := dialWS(t, ts.URL, false, "room=lobby&name=666")
	defer func() { _ = wsA.Close() }()
	wsB, peerB, _ := dialWS(t, ts.URL, false, "room=lobby&name=Bob")
	defer func() { _ = wsB.Close() }()
	waitForEvent(t, wsA, "peer_joined")

	// Peer A creates a text item while named "666"
	resp, err := postJSONWithPeer(
		httpClient,
		ts.URL+"/api/texts",
		tokenA,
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

func TestSecurityP0OriginAndPipeImpersonationBlocked(t *testing.T) {
	cfg := newTestConfig(t)
	srv, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	httpClient := ts.Client()

	// 1. Cross-origin WebSocket must be rejected (B-P0-4)
	wsURL := strings.Replace(ts.URL, "http://", "ws://", 1) + "/api/ws?room=lobby"
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{"https://evil.example.com"}})
	if err == nil {
		t.Fatalf("expected cross-origin WS to fail")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-origin WS, got resp=%v err=%v", resp, err)
	}

	// 2. Non-JSON Content-Type on JSON endpoints must return 415 (B-P0-4)
	wsA, peerA, tokenA := dialWS(t, ts.URL, false, "room=lobby&name=Alice")
	defer func() { _ = wsA.Close() }()
	wsB, peerB, tokenB := dialWS(t, ts.URL, false, "room=lobby&name=Bob")
	defer func() { _ = wsB.Close() }()
	waitForEvent(t, wsA, "peer_joined")

	badCTReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/texts", strings.NewReader(`{"room":"lobby","content":"x"}`))
	badCTReq.Header.Set("Content-Type", "text/plain")
	badCTResp, err := httpClient.Do(badCTReq)
	if err != nil || badCTResp.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("expected 415 on text/plain POST /api/texts, got err=%v resp=%v", err, badCTResp)
	}
	_ = badCTResp.Body.Close()

	// 3. Cross-origin POST with evil Origin must return 403 (B-P0-4)
	evilPost, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/texts", strings.NewReader(`{"room":"lobby","content":"x"}`))
	evilPost.Header.Set("Content-Type", "application/json")
	evilPost.Header.Set("Origin", "https://evil.example.com")
	evilResp, err := httpClient.Do(evilPost)
	if err != nil || evilResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on cross-origin POST, got err=%v resp=%v", err, evilResp)
	}
	_ = evilResp.Body.Close()

	// 4. Pipe sender impersonation (Bob tries creating pipe pretending to be Alice) -> 403 (B-P0-3)
	spoofOffer, _ := json.Marshal(map[string]any{
		"room": "lobby", "senderId": peerA, "targetPeerId": peerB, "fileName": "evil.exe", "fileSize": 10,
	})
	spoofResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/pipes", tokenB, bytes.NewReader(spoofOffer))
	if err != nil || spoofResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on pipe impersonation, got err=%v resp=%v", err, spoofResp)
	}
	_ = spoofResp.Body.Close()

	// 5. Legitimate offer created by Alice cannot be cancelled with empty peerId or missing token (B-P0-3)
	okOfferResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/pipes", tokenA, bytes.NewReader(spoofOffer))
	if err != nil || okOfferResp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 on valid pipe offer, got err=%v resp=%v", err, okOfferResp)
	}
	var created struct {
		Pipe struct {
			ID string `json:"id"`
		} `json:"pipe"`
	}
	_ = json.NewDecoder(okOfferResp.Body).Decode(&created)
	_ = okOfferResp.Body.Close()

	emptyCancelResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/pipes/"+created.Pipe.ID+"/cancel", "", strings.NewReader(`{}`))
	if err != nil || emptyCancelResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on empty peerId cancel, got err=%v resp=%v", err, emptyCancelResp)
	}
	_ = emptyCancelResp.Body.Close()
}

func TestSecurityP1P2HeadersMultiRangeRateLimitAndLAN(t *testing.T) {
	cfg := newTestConfig(t)
	srv, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()

	// Seed a synthetic embedded asset to test ETag, 304, and 404 boundaries cleanly.
	srv.assets["index.html"] = embeddedAsset{data: []byte("<html>ok</html>"), contentType: "text/html; charset=utf-8", etag: `"idx-etag"`}
	srv.assets["assets/app.js"] = embeddedAsset{data: []byte("console.log(1)"), contentType: "text/javascript; charset=utf-8", etag: `"js-etag"`}

	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()
	httpClient := ts.Client()

	// 1. Security headers + ETag + 304 Not Modified on / and /assets/*
	rootResp, err := httpClient.Get(ts.URL + "/")
	if err != nil || rootResp.StatusCode != http.StatusOK {
		t.Fatalf("GET / failed: err=%v resp=%v", err, rootResp)
	}
	_ = rootResp.Body.Close()
	if rootResp.Header.Get("X-Frame-Options") != "DENY" || rootResp.Header.Get("Content-Security-Policy") == "" {
		t.Fatalf("missing security headers: XFO=%q CSP=%q", rootResp.Header.Get("X-Frame-Options"), rootResp.Header.Get("Content-Security-Policy"))
	}
	if rootResp.Header.Get("ETag") != `"idx-etag"` {
		t.Fatalf("missing root ETag: %q", rootResp.Header.Get("ETag"))
	}

	condReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/assets/app.js", nil)
	condReq.Header.Set("If-None-Match", `"js-etag"`)
	condResp, err := httpClient.Do(condReq)
	if err != nil || condResp.StatusCode != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified on matching ETag, got err=%v resp=%v", err, condResp)
	}
	_ = condResp.Body.Close()
	if condResp.Header.Get("X-Frame-Options") != "DENY" || !strings.Contains(condResp.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("304 response lost security/cache headers")
	}

	// 2. Dotfiles, missing /assets/*, /api, and sensitive extensions must return 404 (not 200 index.html)
	for _, blocked := range []string{"/.env", "/.git/HEAD", "/.gitkeep", "/assets/missing.js", "/assets/app.js.map", "/api", "/stats.json"} {
		r, err := httpClient.Get(ts.URL + blocked)
		if err != nil {
			t.Fatalf("GET %s error: %v", blocked, err)
		}
		_ = r.Body.Close()
		if r.StatusCode != http.StatusNotFound {
			t.Fatalf("expected 404 for %s, got %d", blocked, r.StatusCode)
		}
	}

	// 3. Burn-after-reading (maxDownloads=1) cannot be bypassed via multi-range request (B-P1-3)
	payload := []byte("burn-after-reading-must-not-be-bypassed-by-multirange")
	upReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/files?room=lobby&fileName=secret.bin&maxDownloads=1", bytes.NewReader(payload))
	upReq.Header.Set("Content-Type", "application/octet-stream")
	upResp, err := httpClient.Do(upReq)
	if err != nil || upResp.StatusCode != http.StatusCreated {
		t.Fatalf("upload failed: err=%v resp=%v", err, upResp)
	}
	var upItem struct {
		DownloadURL string `json:"downloadUrl"`
	}
	_ = json.NewDecoder(upResp.Body).Decode(&upItem)
	_ = upResp.Body.Close()

	mrReq, _ := http.NewRequest(http.MethodGet, ts.URL+upItem.DownloadURL, nil)
	mrReq.Header.Set("Range", "bytes=0-0, 1-52")
	mrResp, err := httpClient.Do(mrReq)
	if err != nil || mrResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 full response stripping multi-range on burn item, got err=%v resp=%v", err, mrResp)
	}
	got, _ := io.ReadAll(mrResp.Body)
	_ = mrResp.Body.Close()
	if !bytes.Equal(got, payload) {
		t.Fatalf("burn file bytes mismatch")
	}
	// Second download MUST now return 404 (burned!)
	secondResp, _ := httpClient.Get(ts.URL + upItem.DownloadURL)
	_ = secondResp.Body.Close()
	if secondResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on second download of burned file, got %d", secondResp.StatusCode)
	}

	// 4. Oversized text >1 MiB returns 413 TEXT_TOO_LARGE (C-P2-2)
	bigText := `{"room":"lobby","content":"` + strings.Repeat("x", (1<<20)+100) + `"}`
	bigResp, err := postJSONWithPeer(httpClient, ts.URL+"/api/texts", "", strings.NewReader(bigText))
	if err != nil || bigResp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected 413 TEXT_TOO_LARGE for >1MB text, got err=%v resp=%v", err, bigResp)
	}
	_ = bigResp.Body.Close()

	// 5. Pickup code rate limiter returns 429 after burst exhaustion (B-P1-6)
	hit429 := false
	for i := 0; i < 30; i++ {
		r, err := httpClient.Get(ts.URL + "/api/codes/ZZZZZZ")
		if err != nil {
			t.Fatal(err)
		}
		_ = r.Body.Close()
		if r.StatusCode == http.StatusTooManyRequests {
			hit429 = true
			break
		}
	}
	if !hit429 {
		t.Fatalf("expected 429 rate limit on rapid /api/codes/* brute force")
	}

	// 6. DetectLANURLs hides internal host NICs when PublicURL or loopback bind is set (B-P2-3)
	pubURLs := DetectLANURLs(":8080", false, "https://drop.example.com/")
	if len(pubURLs) != 1 || pubURLs[0] != "https://drop.example.com" {
		t.Fatalf("expected only configured PublicURL, got %v", pubURLs)
	}
	loURLs := DetectLANURLs("127.0.0.1:8090", false, "")
	if len(loURLs) != 1 || loURLs[0] != "http://127.0.0.1:8090" {
		t.Fatalf("expected only loopback URL on 127.0.0.1 bind, got %v", loURLs)
	}
}

