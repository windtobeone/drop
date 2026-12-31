package pipe

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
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

