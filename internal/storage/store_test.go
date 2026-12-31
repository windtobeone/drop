package storage

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestStoreSaveDownloadBurnAndActiveProtection(t *testing.T) {
	dir := t.TempDir()
	// Plant a Drop-owned stale file (must be removed) and an unrelated user file (must be preserved!).
	leftover := filepath.Join(dir, "f_stale001.part")
	unrelated := filepath.Join(dir, "keep-me.txt")
	if err := os.WriteFile(leftover, []byte("old"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(unrelated, []byte("user-data"), 0o640); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var removedReasons []string
	store, err := NewStore(dir, 1024, 2048, 30*time.Minute, 24*time.Hour, true, Callbacks{
		OnItemRemoved: func(item TempItem, reason string) {
			mu.Lock()
			removedReasons = append(removedReasons, reason)
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("NewStore failed: %v", err)
	}
	if _, err := os.Stat(leftover); !os.IsNotExist(err) {
		t.Fatalf("expected Drop-owned leftover file to be removed on startup")
	}
	if _, err := os.Stat(unrelated); err != nil {
		t.Fatalf("unrelated user file must NOT be deleted on startup: %v", err)
	}

	payload := []byte("hello burn after reading")
	item, err := store.SaveFile(context.Background(), SaveFileParams{
		Room:         "lobby",
		FileName:     "../../evil\\中文报告.txt",
		MimeType:     "text/plain",
		SenderID:     "p1",
		SenderName:   "Sender",
		MaxDownloads: 1,
	}, bytes.NewReader(payload))
	if err != nil {
		t.Fatalf("SaveFile failed: %v", err)
	}
	if item.Name != "中文报告.txt" {
		t.Fatalf("expected sanitized filename, got %q", item.Name)
	}
	if len(item.Code) != 6 {
		t.Fatalf("expected 6-char code, got %q", item.Code)
	}

	// Acquire two concurrent download handles to verify active download protection.
	_, path1, rel1, err := store.AcquireFileForDownload(item.ID)
	if err != nil {
		t.Fatalf("Acquire 1 failed: %v", err)
	}
	_, path2, rel2, err := store.AcquireFileForDownload(item.ID)
	if err != nil {
		t.Fatalf("Acquire 2 failed: %v", err)
	}

	// Finish first download (triggers burn), file must still exist on disk for second download.
	rel1(true)
	if _, err := os.Stat(path1); err != nil {
		t.Fatalf("file should remain on disk while second download is active: %v", err)
	}
	// Item should no longer be visible for new downloads.
	if _, _, _, err := store.AcquireFileForDownload(item.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after burn, got %v", err)
	}

	// Finish second download; now physical file should be deleted and quota reclaimed.
	data, err := os.ReadFile(path2)
	if err != nil || !bytes.Equal(data, payload) {
		t.Fatalf("second download read mismatch: %v", err)
	}
	rel2(false)

	if _, err := os.Stat(path2); !os.IsNotExist(err) {
		t.Fatalf("expected file to be physically deleted after all active downloads end")
	}
	used, _ := store.StorageUsage()
	if used != 0 {
		t.Fatalf("expected used storage 0, got %d", used)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(removedReasons) != 1 || removedReasons[0] != "burned" {
		t.Fatalf("expected single burned removal callback, got %v", removedReasons)
	}
}

func TestStoreLimitsAndEviction(t *testing.T) {
	dir := t.TempDir()
	var evicted []string
	store, err := NewStore(dir, 500, 1000, 30*time.Minute, 24*time.Hour, true, Callbacks{
		OnItemRemoved: func(item TempItem, reason string) {
			if reason == "evicted" {
				evicted = append(evicted, item.ID)
			}
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Oversized single file must be rejected with ErrFileTooLarge.
	_, err = store.SaveFile(context.Background(), SaveFileParams{
		Room:     "lobby",
		FileName: "too-big.bin",
	}, bytes.NewReader(make([]byte, 501)))
	if !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("expected ErrFileTooLarge, got %v", err)
	}

	// Save two 400-byte files (800 / 1000 used).
	f1, err := store.SaveFile(context.Background(), SaveFileParams{Room: "lobby", FileName: "f1.bin"}, bytes.NewReader(make([]byte, 400)))
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(5 * time.Millisecond)
	f2, err := store.SaveFile(context.Background(), SaveFileParams{Room: "lobby", FileName: "f2.bin"}, bytes.NewReader(make([]byte, 400)))
	if err != nil {
		t.Fatal(err)
	}

	// Third 400-byte file should automatically evict oldest file f1.
	f3, err := store.SaveFile(context.Background(), SaveFileParams{Room: "lobby", FileName: "f3.bin"}, bytes.NewReader(make([]byte, 400)))
	if err != nil {
		t.Fatalf("expected eviction to make space, got error: %v", err)
	}
	if len(evicted) != 1 || evicted[0] != f1.ID {
		t.Fatalf("expected f1 (%s) to be evicted, got %v", f1.ID, evicted)
	}
	used, _ := store.StorageUsage()
	if used != 800 {
		t.Fatalf("expected used storage 800, got %d", used)
	}

	// Lock both remaining files as active downloads; uploading 400 bytes must now fail with ErrStorageFull.
	_, _, rel2, err := store.AcquireFileForDownload(f2.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, _, rel3, err := store.AcquireFileForDownload(f3.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer rel2(false)
	defer rel3(false)

	_, err = store.SaveFile(context.Background(), SaveFileParams{Room: "lobby", FileName: "f4.bin"}, bytes.NewReader(make([]byte, 400)))
	if !errors.Is(err, ErrStorageFull) {
		t.Fatalf("expected ErrStorageFull when active downloads pin quota, got %v", err)
	}
}

func TestStoreExpirationAndTextVisibility(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(dir, 1024, 2048, 30*time.Minute, 24*time.Hour, true, Callbacks{})
	if err != nil {
		t.Fatal(err)
	}

	// Save a public text and a targeted text.
	pub, err := store.SaveText(SaveTextParams{
		Room:       "room1",
		Content:    "public note",
		SenderID:   "p1",
		SenderName: "Alice",
	})
	if err != nil {
		t.Fatal(err)
	}
	priv, err := store.SaveText(SaveTextParams{
		Room:         "room1",
		Content:      "secret for p2",
		SenderID:     "p1",
		SenderName:   "Alice",
		TargetPeerID: "p2",
	})
	if err != nil {
		t.Fatal(err)
	}

	if got := store.ListVisible("room1", "p3"); len(got) != 1 || got[0].ID != pub.ID {
		t.Fatalf("p3 should only see public item, got %+v", got)
	}
	if got := store.ListVisible("room1", "p2"); len(got) != 2 {
		t.Fatalf("p2 should see both public and targeted item, got %d", len(got))
	}

	// Force expiration and run sweep.
	store.mu.Lock()
	store.entries[priv.ID].item.ExpiresAt = time.Now().UTC().Add(-time.Second)
	store.mu.Unlock()

	cleaned := store.CleanupExpired()
	if cleaned != 1 {
		t.Fatalf("expected 1 expired item cleaned, got %d", cleaned)
	}
	if _, err := store.GetByCode(priv.Code); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected expired code to be gone, got %v", err)
	}
	if !strings.Contains(ContentDispositionHeader("测试 报告.pdf"), "filename*=UTF-8''") {
		t.Fatalf("expected RFC5987 UTF-8 header encoding")
	}
}

func TestStoreMultiTargetVisibility(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(dir, 1024, 4096, 30*time.Minute, 24*time.Hour, true, Callbacks{})
	if err != nil {
		t.Fatal(err)
	}

	item, err := store.SaveFile(context.Background(), SaveFileParams{
		Room:            "lobby",
		FileName:        "team-only.bin",
		SenderID:        "p_sender",
		SenderName:      "Sender",
		TargetPeerIDs:   []string{"p_b", "p_c", "p_b"}, // duplicates should be collapsed
		TargetPeerNames: []string{"Bob", "Carol"},
	}, bytes.NewReader([]byte("secret-group-payload")))
	if err != nil {
		t.Fatal(err)
	}
	if len(item.TargetPeerIDs) != 2 {
		t.Fatalf("expected 2 deduplicated targets, got %v", item.TargetPeerIDs)
	}
	if item.TargetPeerID != "" {
		t.Fatalf("multi-target item should leave legacy single TargetPeerID empty, got %q", item.TargetPeerID)
	}

	for _, allowed := range []string{"p_sender", "p_b", "p_c"} {
		if got := store.ListVisible("lobby", allowed); len(got) != 1 {
			t.Fatalf("peer %s should see multi-target item, got %d", allowed, len(got))
		}
	}
	if got := store.ListVisible("lobby", "p_outsider"); len(got) != 0 {
		t.Fatalf("outsider must not see multi-target item, got %d", len(got))
	}
}

func TestStoreCodePrivateVisibilityCustomCodeAndOwnerDelete(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(dir, 1024, 4096, 30*time.Minute, 24*time.Hour, true, Callbacks{})
	if err != nil {
		t.Fatal(err)
	}

	// Invalid custom code rejected
	if _, err := store.SaveText(SaveTextParams{
		Room: "lobby", Content: "bad code", SenderID: "p_owner", Visibility: VisibilityCode, CustomCode: "12",
	}); !errors.Is(err, ErrInvalidCode) {
		t.Fatalf("expected ErrInvalidCode for short code, got %v", err)
	}

	// Private code-only file with custom code
	priv, err := store.SaveFile(context.Background(), SaveFileParams{
		Room:       "lobby",
		FileName:   "locker.pdf",
		SenderID:   "p_owner",
		SenderName: "Owner",
		Visibility: VisibilityCode,
		CustomCode: "ab88",
	}, bytes.NewReader([]byte("locker-payload")))
	if err != nil {
		t.Fatalf("SaveFile private failed: %v", err)
	}
	if priv.Visibility != VisibilityCode || priv.Code != "AB88" || priv.DeleteToken == "" {
		t.Fatalf("unexpected private item: %+v", priv)
	}

	// Duplicate active custom code must return ErrCodeInUse
	if _, err := store.SaveText(SaveTextParams{
		Room: "lobby", Content: "dup", SenderID: "p_other", Visibility: VisibilityCode, CustomCode: "AB88",
	}); !errors.Is(err, ErrCodeInUse) {
		t.Fatalf("expected ErrCodeInUse, got %v", err)
	}

	// Visibility: only owner sees it in room listing; others see 0 items, and DeleteToken must NOT leak!
	ownerList := store.ListVisible("lobby", "p_owner")
	if len(ownerList) != 1 || ownerList[0].DeleteToken != "" {
		t.Fatalf("expected owner to see item without deleteToken leak, got %+v", ownerList)
	}
	if otherList := store.ListVisible("lobby", "p_stranger"); len(otherList) != 0 {
		t.Fatalf("stranger must see 0 items for code-private locker, got %d", len(otherList))
	}

	// Anyone with the code can look it up (without DeleteToken leak)
	found, err := store.GetByCode("ab88")
	if err != nil || found.ID != priv.ID || found.DeleteToken != "" {
		t.Fatalf("GetByCode failed or leaked token: found=%+v err=%v", found, err)
	}

	// Non-owner deletion must fail with ErrForbidden
	if err := store.Delete(priv.ID, "lobby", "", "p_stranger"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for stranger peerId, got %v", err)
	}
	if err := store.Delete(priv.ID, "lobby", "wrong-token", ""); !errors.Is(err, ErrForbidden) {
		t.Fatalf("expected ErrForbidden for wrong token, got %v", err)
	}

	// Owner deletion via DeleteToken succeeds and frees custom code AB88
	if err := store.Delete(priv.ID, "lobby", priv.DeleteToken, ""); err != nil {
		t.Fatalf("owner delete by token failed: %v", err)
	}
	if err := store.CheckCodeAvailable("AB88"); err != nil {
		t.Fatalf("expected AB88 to be reusable after delete, got %v", err)
	}
}

func TestStoreUpdatePeerNameSyncsSenderAndTargets(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(dir, 1024, 4096, 30*time.Minute, 24*time.Hour, true, Callbacks{})
	if err != nil {
		t.Fatal(err)
	}

	f, err := store.SaveFile(context.Background(), SaveFileParams{
		Room:            "lobby",
		FileName:        "doc.md",
		SenderID:        "p_alice",
		SenderName:      "666",
		Visibility:      VisibilityCode,
		TargetPeerIDs:   nil,
		TargetPeerNames: nil,
	}, bytes.NewReader([]byte("hello")))
	if err != nil {
		t.Fatal(err)
	}
	txt, err := store.SaveText(SaveTextParams{
		Room:            "lobby",
		Content:         "for alice",
		SenderID:        "p_bob",
		SenderName:      "Bob",
		TargetPeerIDs:   []string{"p_alice", "p_carol"},
		TargetPeerNames: []string{"666", "Carol"},
	})
	if err != nil {
		t.Fatal(err)
	}

	if n := store.UpdatePeerName("p_alice", "张三"); n != 2 {
		t.Fatalf("expected 2 updated items, got %d", n)
	}

	gotF, err := store.GetByCode(f.Code)
	if err != nil || gotF.SenderName != "张三" {
		t.Fatalf("expected updated SenderName=张三, got %+v err=%v", gotF, err)
	}
	gotTxt, err := store.GetByCode(txt.Code)
	if err != nil || len(gotTxt.TargetPeerNames) != 2 || gotTxt.TargetPeerNames[0] != "张三" || gotTxt.TargetPeerNames[1] != "Carol" {
		t.Fatalf("expected updated TargetPeerNames=[张三 Carol], got %+v err=%v", gotTxt, err)
	}
}

func TestStoreConcurrentQuotaEnforcement(t *testing.T) {
	dir := t.TempDir()
	const maxStorage = 1024 * 1024 // 1 MiB
	store, err := NewStore(dir, 512*1024, maxStorage, 30*time.Minute, 24*time.Hour, true, Callbacks{})
	if err != nil {
		t.Fatal(err)
	}

	// Launch 8 concurrent 400 KiB uploads (3.2 MiB total > 1 MiB cap); usedStorage must NEVER exceed maxStorage.
	var wg sync.WaitGroup
	payload := bytes.Repeat([]byte("A"), 400*1024)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, _ = store.SaveFile(context.Background(), SaveFileParams{
				Room:     "lobby",
				FileName: "concurrent.bin",
			}, bytes.NewReader(payload))
		}(i)
	}
	wg.Wait()

	used, max := store.StorageUsage()
	if used > max {
		t.Fatalf("concurrent uploads exceeded maxStorage: used=%d max=%d", used, max)
	}
	if store.inFlightBytes != 0 {
		t.Fatalf("expected inFlightBytes=0 after uploads settle, got %d", store.inFlightBytes)
	}
}

