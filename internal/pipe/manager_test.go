package pipe

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

func TestPipeZeroDiskStreamingEndToEnd(t *testing.T) {
	payload := make([]byte, 2*1024*1024+137) // >2 MiB non-aligned
	if _, err := rand.Read(payload); err != nil {
		t.Fatal(err)
	}
	wantHash := sha256.Sum256(payload)

	readyCh := make(chan string, 1)
	completedCh := make(chan int64, 1)

	mgr := NewManager(10<<20, 5*time.Second, Callbacks{
		OnReady: func(offer Offer, uploadURL string) {
			readyCh <- uploadURL
		},
		OnCompleted: func(offer Offer, bytesTransferred int64) {
			completedCh <- bytesTransferred
		},
	})

	created, err := mgr.CreateOffer(CreateParams{
		Room:           "lobby",
		SenderID:       "p_sender",
		SenderName:     "Sender",
		TargetPeerID:   "p_target",
		TargetPeerName: "Target",
		FileName:       "stream-test.bin",
		FileSize:       int64(len(payload)),
		MimeType:       "application/octet-stream",
	})
	if err != nil {
		t.Fatalf("CreateOffer failed: %v", err)
	}

	rec := httptest.NewRecorder()
	var wg sync.WaitGroup
	var dlErr, ulErr error
	var ulWritten int64

	wg.Add(1)
	go func() {
		defer wg.Done()
		dlErr = mgr.ServeDownload(context.Background(), created.Offer.ID, created.DownloadToken, rec)
	}()

	select {
	case <-readyCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for OnReady callback")
	}

	ulWritten, ulErr = mgr.ServeUpload(context.Background(), created.Offer.ID, created.UploadToken, bytes.NewReader(payload))
	wg.Wait()

	if dlErr != nil {
		t.Fatalf("ServeDownload error: %v", dlErr)
	}
	if ulErr != nil {
		t.Fatalf("ServeUpload error: %v", ulErr)
	}
	if ulWritten != int64(len(payload)) {
		t.Fatalf("expected %d written, got %d", len(payload), ulWritten)
	}

	gotHash := sha256.Sum256(rec.Body.Bytes())
	if gotHash != wantHash {
		t.Fatalf("streamed content SHA-256 mismatch")
	}

	select {
	case n := <-completedCh:
		if n != int64(len(payload)) {
			t.Fatalf("expected OnCompleted bytes=%d, got %d", len(payload), n)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("expected OnCompleted callback")
	}
}

func TestPipeRejectCancelAndAuth(t *testing.T) {
	rejectedCh := make(chan string, 1)
	closedCh := make(chan string, 1)

	mgr := NewManager(1024, 5*time.Second, Callbacks{
		OnRejected: func(offer Offer, reason string) {
			rejectedCh <- offer.ID
		},
		OnClosed: func(offer Offer, status, reason string) {
			closedCh <- status
		},
	})

	// Reject test
	o1, err := mgr.CreateOffer(CreateParams{
		Room: "lobby", SenderID: "s1", TargetPeerID: "t1", FileName: "a.bin", FileSize: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.Reject(o1.Offer.ID, "wrong_peer"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
	if err := mgr.Reject(o1.Offer.ID, "t1"); err != nil {
		t.Fatalf("Reject failed: %v", err)
	}
	select {
	case id := <-rejectedCh:
		if id != o1.Offer.ID {
			t.Fatalf("unexpected rejected id %s", id)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnRejected callback")
	}

	// Token mismatch & Cancel test
	o2, err := mgr.CreateOffer(CreateParams{
		Room: "lobby", SenderID: "s1", TargetPeerID: "t1", FileName: "b.bin", FileSize: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := mgr.ServeDownload(context.Background(), o2.Offer.ID, "bad-token", httptest.NewRecorder()); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden on bad token, got %v", err)
	}
	if err := mgr.Cancel(o2.Offer.ID, ""); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden on empty peerID cancel, got %v", err)
	}
	if err := mgr.Cancel(o2.Offer.ID, "s1"); err != nil {
		t.Fatalf("Cancel failed: %v", err)
	}
	select {
	case status := <-closedCh:
		if status != "cancelled" {
			t.Fatalf("expected cancelled status, got %s", status)
		}
	case <-time.After(time.Second):
		t.Fatal("expected OnClosed callback")
	}

	// MaxFileSize enforcement
	if _, err := mgr.CreateOffer(CreateParams{
		Room: "lobby", SenderID: "s1", TargetPeerID: "t1", FileName: "huge.bin", FileSize: 2048,
	}); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("expected ErrFileTooLarge, got %v", err)
	}
}

func TestPipePeekOfferNonConsuming(t *testing.T) {
	readyFired := false
	mgr := NewManager(10<<20, 5*time.Second, Callbacks{
		OnReady: func(offer Offer, uploadURL string) {
			readyFired = true
		},
	})

	payload := []byte("head-probe-must-not-consume-pipe-session")
	created, err := mgr.CreateOffer(CreateParams{
		Room: "lobby", SenderID: "s1", TargetPeerID: "t1", FileName: "中文报告.pdf", FileSize: int64(len(payload)),
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := mgr.PeekOffer(created.Offer.ID, "wrong"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
	if _, err := mgr.PeekOffer("pipe_unknown", created.DownloadToken); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}

	// Multiple PeekOffer calls must succeed without firing OnReady or changing status
	for i := 0; i < 2; i++ {
		offer, err := mgr.PeekOffer(created.Offer.ID, created.DownloadToken)
		if err != nil {
			t.Fatalf("PeekOffer #%d failed: %v", i+1, err)
		}
		if offer.FileName != "中文报告.pdf" || offer.FileSize != int64(len(payload)) || offer.Status != "waiting_accept" {
			t.Fatalf("unexpected peeked offer: %+v", offer)
		}
	}
	if readyFired {
		t.Fatal("PeekOffer must not fire OnReady")
	}

	// Subsequent download + upload must still succeed cleanly
	readyCh := make(chan struct{}, 1)
	mgr.callbacks.OnReady = func(offer Offer, uploadURL string) {
		readyCh <- struct{}{}
	}
	rec := httptest.NewRecorder()
	var wg sync.WaitGroup
	var dlErr error
	wg.Add(1)
	go func() {
		defer wg.Done()
		dlErr = mgr.ServeDownload(context.Background(), created.Offer.ID, created.DownloadToken, rec)
	}()
	select {
	case <-readyCh:
	case <-time.After(2 * time.Second):
		t.Fatal("expected OnReady after ServeDownload")
	}
	if _, err := mgr.ServeUpload(context.Background(), created.Offer.ID, created.UploadToken, bytes.NewReader(payload)); err != nil {
		t.Fatalf("ServeUpload failed: %v", err)
	}
	wg.Wait()
	if dlErr != nil {
		t.Fatalf("ServeDownload failed: %v", dlErr)
	}
	if !bytes.Equal(rec.Body.Bytes(), payload) {
		t.Fatalf("payload mismatch after PeekOffer")
	}
}

func TestPipeBatchExtendsSiblingWaitingOffers(t *testing.T) {
	readyCh := make(chan string, 4)
	mgr := NewManager(10<<20, 260*time.Millisecond, Callbacks{
		OnReady: func(offer Offer, uploadURL string) {
			readyCh <- offer.ID
		},
	})

	p1 := []byte("first-file-in-batch")
	p2 := []byte("second-file-in-batch")
	o1, err := mgr.CreateOffer(CreateParams{
		Room: "lobby", SenderID: "s1", TargetPeerID: "t1", FileName: "1.txt", FileSize: int64(len(p1)),
	})
	if err != nil {
		t.Fatal(err)
	}
	o2, err := mgr.CreateOffer(CreateParams{
		Room: "lobby", SenderID: "s1", TargetPeerID: "t1", FileName: "2.txt", FileSize: int64(len(p2)),
	})
	if err != nil {
		t.Fatal(err)
	}

	// Wait 160ms, then stream offer #1 (this must refresh offer #2's 260ms timer to ~420ms).
	time.Sleep(160 * time.Millisecond)

	rec1 := httptest.NewRecorder()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		_ = mgr.ServeDownload(context.Background(), o1.Offer.ID, o1.DownloadToken, rec1)
	}()
	<-readyCh
	if _, err := mgr.ServeUpload(context.Background(), o1.Offer.ID, o1.UploadToken, bytes.NewReader(p1)); err != nil {
		t.Fatalf("upload #1 failed: %v", err)
	}
	wg.Wait()

	// Wait another 160ms (total ~320ms > original 260ms timeout): offer #2 must still be alive!
	time.Sleep(160 * time.Millisecond)
	rec2 := httptest.NewRecorder()
	var dl2Err error
	wg.Add(1)
	go func() {
		defer wg.Done()
		dl2Err = mgr.ServeDownload(context.Background(), o2.Offer.ID, o2.DownloadToken, rec2)
	}()
	select {
	case <-readyCh:
	case <-time.After(time.Second):
		t.Fatal("offer #2 expired prematurely instead of being extended")
	}
	if _, err := mgr.ServeUpload(context.Background(), o2.Offer.ID, o2.UploadToken, bytes.NewReader(p2)); err != nil {
		t.Fatalf("upload #2 failed: %v", err)
	}
	wg.Wait()
	if dl2Err != nil {
		t.Fatalf("download #2 failed: %v", dl2Err)
	}
	if !bytes.Equal(rec2.Body.Bytes(), p2) {
		t.Fatalf("payload #2 mismatch")
	}
}

func TestPipeKeepAliveSequentialBatchNoDeadlinePoison(t *testing.T) {
	readyCh := make(chan string, 16)
	mgr := NewManager(10<<20, 5*time.Second, Callbacks{
		OnReady: func(offer Offer, uploadURL string) {
			readyCh <- uploadURL
		},
	})

	mux := http.NewServeMux()
	mux.HandleFunc("GET /download", func(w http.ResponseWriter, r *http.Request) {
		_ = mgr.ServeDownload(r.Context(), r.URL.Query().Get("id"), r.URL.Query().Get("token"), w)
	})
	mux.HandleFunc("PUT /upload", func(w http.ResponseWriter, r *http.Request) {
		_, err := mgr.ServeUpload(r.Context(), r.URL.Query().Get("id"), r.URL.Query().Get("token"), r.Body, http.NewResponseController(w))
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusOK)
	})

	ts := httptest.NewServer(mux)
	defer ts.Close()

	// Dedicated persistent HTTP/1.1 clients to force Keep-Alive socket reuse across sequential files.
	dlClient := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: 1}}
	ulClient := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: 1}}
	defer dlClient.CloseIdleConnections()
	defer ulClient.CloseIdleConnections()

	const count = 8
	for i := 0; i < count; i++ {
		payload := bytes.Repeat([]byte{byte('a' + i)}, 4096*(i+1))
		created, err := mgr.CreateOffer(CreateParams{
			Room: "lobby", SenderID: "s1", TargetPeerID: "t1",
			FileName: fmt.Sprintf("file-%d.bin", i), FileSize: int64(len(payload)),
		})
		if err != nil {
			t.Fatalf("CreateOffer %d failed: %v", i, err)
		}

		dlDone := make(chan error, 1)
		go func() {
			resp, err := dlClient.Get(fmt.Sprintf("%s/download?id=%s&token=%s", ts.URL, created.Offer.ID, created.DownloadToken))
			if err != nil {
				dlDone <- err
				return
			}
			defer resp.Body.Close()
			got, err := io.ReadAll(resp.Body)
			if err != nil {
				dlDone <- err
				return
			}
			if resp.StatusCode != http.StatusOK {
				dlDone <- fmt.Errorf("status=%d", resp.StatusCode)
				return
			}
			if !bytes.Equal(got, payload) {
				dlDone <- fmt.Errorf("payload mismatch len=%d want=%d", len(got), len(payload))
				return
			}
			dlDone <- nil
		}()

		select {
		case <-readyCh:
		case <-time.After(2 * time.Second):
			t.Fatalf("file %d timed out waiting for ready", i)
		}

		req, err := http.NewRequest(http.MethodPut, fmt.Sprintf("%s/upload?id=%s&token=%s", ts.URL, created.Offer.ID, created.UploadToken), bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		resp, err := ulClient.Do(req)
		if err != nil {
			t.Fatalf("upload %d failed: %v", i, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("upload %d status=%d", i, resp.StatusCode)
		}

		if err := <-dlDone; err != nil {
			t.Fatalf("download %d failed: %v", i, err)
		}
	}
}

