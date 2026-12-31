package storage

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	MaxTextSize       = 1 << 20 // 1 MiB per text message
	MaxTextsPerRoom   = 100
	shortCodeAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
	shortCodeLength   = 6

	VisibilityPublic   = "public"
	VisibilityCode     = "code"
	VisibilityTargeted = "targeted"
)

var (
	ErrNotFound     = errors.New("item not found")
	ErrExpired      = errors.New("item expired")
	ErrFileTooLarge = errors.New("file exceeds max file size")
	ErrStorageFull  = errors.New("temporary storage quota exceeded")
	ErrTextTooLarge = errors.New("text exceeds maximum size (1MB)")
	ErrEmptyText    = errors.New("text content cannot be empty")
	ErrNotAFile     = errors.New("item is not a file")
	ErrForbidden    = errors.New("only the sender can delete this item")
	ErrInvalidCode  = errors.New("custom pickup code must be 4 to 8 letters or digits")
	ErrCodeInUse    = errors.New("pickup code is already in use")
)

// TempItem represents a temporary stored file or in-memory text snippet.
type TempItem struct {
	ID              string    `json:"id"`
	Code            string    `json:"code"`
	Room            string    `json:"room"`
	Visibility      string    `json:"visibility"` // "public" | "code" | "targeted"
	Kind            string    `json:"kind"`       // "file" | "text"
	Name            string    `json:"name"`
	MimeType        string    `json:"mimeType"`
	Size            int64     `json:"size"`
	TextContent     string    `json:"textContent"`
	SenderID        string    `json:"senderId"`
	SenderName      string    `json:"senderName"`
	TargetPeerID    string    `json:"targetPeerId"`
	TargetPeerIDs   []string  `json:"targetPeerIds,omitempty"`
	TargetPeerNames []string  `json:"targetPeerNames,omitempty"`
	CreatedAt       time.Time `json:"createdAt"`
	ExpiresAt       time.Time `json:"expiresAt"`
	MaxDownloads    int       `json:"maxDownloads"`
	DownloadCount   int       `json:"downloadCount"`
	DownloadURL     string    `json:"downloadUrl"`
	DeleteToken     string    `json:"deleteToken,omitempty"`
}

// EffectiveTargetPeerIDs returns the deduplicated list of target peer IDs for this item.
func (t TempItem) EffectiveTargetPeerIDs() []string {
	return normalizePeerIDList(t.TargetPeerID, t.TargetPeerIDs)
}

// IsTargeted reports whether the item is restricted to specific recipient peers.
func (t TempItem) IsTargeted() bool {
	return t.Visibility == VisibilityTargeted || len(t.TargetPeerIDs) > 0 || strings.TrimSpace(t.TargetPeerID) != ""
}

// IsCodePrivate reports whether the item is hidden from other peers unless looked up by pickup code.
func (t TempItem) IsCodePrivate() bool {
	return t.Visibility == VisibilityCode
}

// IsVisibleTo reports whether peerID is allowed to see this item in room listings.
func (t TempItem) IsVisibleTo(peerID string) bool {
	if t.IsCodePrivate() {
		return peerID != "" && t.SenderID != "" && t.SenderID == peerID
	}
	if !t.IsTargeted() {
		return true
	}
	if peerID == "" {
		return false
	}
	if t.SenderID == peerID {
		return true
	}
	for _, id := range t.EffectiveTargetPeerIDs() {
		if id == peerID {
			return true
		}
	}
	return false
}

// SaveFileParams contains metadata for saving a streamed upload.
type SaveFileParams struct {
	Room            string
	FileName        string
	MimeType        string
	SenderID        string
	SenderName      string
	Visibility      string
	CustomCode      string
	TargetPeerID    string
	TargetPeerIDs   []string
	TargetPeerNames []string
	TTL             time.Duration
	MaxDownloads    int
}

// SaveTextParams contains metadata for saving an in-memory text snippet.
type SaveTextParams struct {
	Room            string
	Content         string
	SenderID        string
	SenderName      string
	Visibility      string
	CustomCode      string
	TargetPeerID    string
	TargetPeerIDs   []string
	TargetPeerNames []string
	TTL             time.Duration
}

// Callbacks decouples storage lifecycle events from the WebSocket hub.
type Callbacks struct {
	OnItemRemoved    func(item TempItem, reason string)
	OnItemUpdated    func(item TempItem)
	OnStorageUpdated func(used, max int64)
}

type storedEntry struct {
	item            TempItem
	filePath        string
	deleteToken     string
	activeDownloads int
	deleted         bool
}

// Store manages temporary files on disk and text snippets in memory with automatic cleanup.
type Store struct {
	dataDir     string
	maxFileSize int64
	maxStorage  int64
	defaultTTL  time.Duration
	maxTTL      time.Duration
	callbacks   Callbacks

	mu          sync.Mutex
	entries     map[string]*storedEntry // id -> entry (includes deleting entries with active downloads)
	byCode      map[string]string       // UPPERCASE code -> id (only active visible entries)
	usedStorage int64
}

// NewStore prepares the temporary directory and initializes the Store.
func NewStore(dataDir string, maxFileSize, maxStorage int64, defaultTTL, maxTTL time.Duration, cleanOnStart bool, cb Callbacks) (*Store, error) {
	absDir, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("resolve data dir: %w", err)
	}
	if err := os.MkdirAll(absDir, 0o750); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	if cleanOnStart {
		if err := cleanDirContents(absDir); err != nil {
			return nil, fmt.Errorf("clean data dir on start: %w", err)
		}
	}

	return &Store{
		dataDir:     absDir,
		maxFileSize: maxFileSize,
		maxStorage:  maxStorage,
		defaultTTL:  defaultTTL,
		maxTTL:      maxTTL,
		callbacks:   cb,
		entries:     make(map[string]*storedEntry),
		byCode:      make(map[string]string),
	}, nil
}

// StorageUsage returns current used temporary bytes and configured maximum bytes.
func (s *Store) StorageUsage() (used, max int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.usedStorage, s.maxStorage
}

// SanitizeCustomCode validates an optional custom pickup code (4..8 ASCII letters/digits).
func SanitizeCustomCode(raw string) (string, error) {
	norm := strings.ToUpper(strings.TrimSpace(raw))
	if norm == "" {
		return "", nil
	}
	if len(norm) < 4 || len(norm) > 8 {
		return "", ErrInvalidCode
	}
	for _, r := range norm {
		if !((r >= '0' && r <= '9') || (r >= 'A' && r <= 'Z')) {
			return "", ErrInvalidCode
		}
	}
	return norm, nil
}

// CheckCodeAvailable validates a custom pickup code and verifies it is not currently in use.
func (s *Store) CheckCodeAvailable(raw string) error {
	norm, err := SanitizeCustomCode(raw)
	if err != nil || norm == "" {
		return err
	}
	now := time.Now().UTC()
	var toRemoveFiles []string
	var removedEvents []removedEvent

	s.mu.Lock()
	toRemoveFiles, removedEvents = s.purgeExpiredLocked(now)
	_, inUse := s.byCode[norm]
	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	if len(toRemoveFiles) > 0 || len(removedEvents) > 0 {
		s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
	}
	if inUse {
		return ErrCodeInUse
	}
	return nil
}

// SaveFile streams reader directly to disk, enforcing single-file and total-storage quotas.
func (s *Store) SaveFile(ctx context.Context, params SaveFileParams, reader io.Reader) (*TempItem, error) {
	customCode, err := SanitizeCustomCode(params.CustomCode)
	if err != nil {
		return nil, err
	}

	id := generateID("f_")
	partPath := filepath.Join(s.dataDir, id+".part")
	finalPath := filepath.Join(s.dataDir, id)

	f, err := os.OpenFile(partPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o640)
	if err != nil {
		return nil, fmt.Errorf("create temp file: %w", err)
	}

	cleanupPart := true
	defer func() {
		if cleanupPart {
			_ = f.Close()
			_ = os.Remove(partPath)
		}
	}()

	// Bound streaming read to avoid filling disk beyond configured limits.
	readCap := s.maxStorage
	if s.maxFileSize > 0 && s.maxFileSize < readCap {
		readCap = s.maxFileSize
	}

	written, exceededLimit, err := copyWithContextAndLimit(ctx, f, reader, readCap)
	if err != nil {
		return nil, err
	}
	if exceededLimit {
		if s.maxFileSize > 0 && written > s.maxFileSize {
			return nil, ErrFileTooLarge
		}
		return nil, ErrStorageFull
	}
	if s.maxFileSize > 0 && written > s.maxFileSize {
		return nil, ErrFileTooLarge
	}
	if err := f.Close(); err != nil {
		return nil, fmt.Errorf("close temp file: %w", err)
	}

	now := time.Now().UTC()
	ttl := s.clampTTL(params.TTL)
	maxDl := params.MaxDownloads
	if maxDl < 0 {
		maxDl = 0
	}

	cleanName := SanitizeFileName(params.FileName)
	mimeType := strings.TrimSpace(params.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	var toRemoveFiles []string
	var removedEvents []removedEvent

	s.mu.Lock()
	if written > s.maxStorage {
		s.mu.Unlock()
		return nil, ErrStorageFull
	}

	// First purge expired items, then evict oldest inactive files if needed.
	expFiles, expEvents := s.purgeExpiredLocked(now)
	toRemoveFiles = append(toRemoveFiles, expFiles...)
	removedEvents = append(removedEvents, expEvents...)

	if s.usedStorage+written > s.maxStorage {
		evFiles, evEvents, ok := s.evictForSpaceLocked(written)
		toRemoveFiles = append(toRemoveFiles, evFiles...)
		removedEvents = append(removedEvents, evEvents...)
		if !ok {
			used, max := s.usedStorage, s.maxStorage
			s.mu.Unlock()
			s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
			return nil, ErrStorageFull
		}
	}

	if customCode != "" {
		if _, exists := s.byCode[customCode]; exists {
			used, max := s.usedStorage, s.maxStorage
			s.mu.Unlock()
			s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
			return nil, ErrCodeInUse
		}
	}

	if err := os.Rename(partPath, finalPath); err != nil {
		used, max := s.usedStorage, s.maxStorage
		s.mu.Unlock()
		s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
		return nil, fmt.Errorf("commit temp file: %w", err)
	}
	cleanupPart = false

	targetIDs := normalizePeerIDList(params.TargetPeerID, params.TargetPeerIDs)
	primaryTarget := ""
	if len(targetIDs) == 1 {
		primaryTarget = targetIDs[0]
	}
	visibility := normalizeVisibility(params.Visibility, len(targetIDs) > 0)

	code := customCode
	if code == "" {
		code = s.generateUniqueCodeLocked()
	}
	deleteToken := generateToken()
	item := TempItem{
		ID:              id,
		Code:            code,
		Room:            params.Room,
		Visibility:      visibility,
		Kind:            "file",
		Name:            cleanName,
		MimeType:        mimeType,
		Size:            written,
		SenderID:        params.SenderID,
		SenderName:      params.SenderName,
		TargetPeerID:    primaryTarget,
		TargetPeerIDs:   targetIDs,
		TargetPeerNames: append([]string(nil), params.TargetPeerNames...),
		CreatedAt:       now,
		ExpiresAt:       now.Add(ttl),
		MaxDownloads:    maxDl,
		DownloadCount:   0,
		DownloadURL:     "/api/files/" + id + "/download",
	}

	s.entries[id] = &storedEntry{
		item:        item,
		filePath:    finalPath,
		deleteToken: deleteToken,
	}
	s.byCode[code] = id
	s.usedStorage += written
	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, true)
	out := item
	out.DeleteToken = deleteToken
	return &out, nil
}

// SaveText stores a short text snippet purely in memory with TTL expiration.
func (s *Store) SaveText(params SaveTextParams) (*TempItem, error) {
	if strings.TrimSpace(params.Content) == "" {
		return nil, ErrEmptyText
	}
	if len(params.Content) > MaxTextSize {
		return nil, ErrTextTooLarge
	}
	customCode, err := SanitizeCustomCode(params.CustomCode)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	ttl := s.clampTTL(params.TTL)
	id := generateID("t_")

	preview := summarizeTextTitle(params.Content)

	var removedEvents []removedEvent
	var toRemoveFiles []string

	s.mu.Lock()
	expFiles, expEvents := s.purgeExpiredLocked(now)
	toRemoveFiles = append(toRemoveFiles, expFiles...)
	removedEvents = append(removedEvents, expEvents...)

	if customCode != "" {
		if _, exists := s.byCode[customCode]; exists {
			used, max := s.usedStorage, s.maxStorage
			s.mu.Unlock()
			s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
			return nil, ErrCodeInUse
		}
	}

	// Bound per-room in-memory text count to prevent unbounded RAM growth.
	evTextEvents := s.enforceRoomTextLimitLocked(params.Room, MaxTextsPerRoom-1)
	removedEvents = append(removedEvents, evTextEvents...)

	targetIDs := normalizePeerIDList(params.TargetPeerID, params.TargetPeerIDs)
	primaryTarget := ""
	if len(targetIDs) == 1 {
		primaryTarget = targetIDs[0]
	}
	visibility := normalizeVisibility(params.Visibility, len(targetIDs) > 0)

	code := customCode
	if code == "" {
		code = s.generateUniqueCodeLocked()
	}
	deleteToken := generateToken()
	item := TempItem{
		ID:              id,
		Code:            code,
		Room:            params.Room,
		Visibility:      visibility,
		Kind:            "text",
		Name:            preview,
		MimeType:        "text/plain; charset=utf-8",
		Size:            int64(len(params.Content)),
		TextContent:     params.Content,
		SenderID:        params.SenderID,
		SenderName:      params.SenderName,
		TargetPeerID:    primaryTarget,
		TargetPeerIDs:   targetIDs,
		TargetPeerNames: append([]string(nil), params.TargetPeerNames...),
		CreatedAt:       now,
		ExpiresAt:       now.Add(ttl),
	}

	s.entries[id] = &storedEntry{
		item:        item,
		deleteToken: deleteToken,
	}
	s.byCode[code] = id
	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
	out := item
	out.DeleteToken = deleteToken
	return &out, nil
}

// UpdatePeerName synchronizes the latest display name for all active temporary items
// sent by or targeted to peerID.
func (s *Store) UpdatePeerName(peerID, displayName string) int {
	cleanID := strings.TrimSpace(peerID)
	cleanName := strings.TrimSpace(displayName)
	if cleanID == "" || cleanName == "" {
		return 0
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	updated := 0
	for _, e := range s.entries {
		if e.deleted {
			continue
		}
		changed := false
		if e.item.SenderID == cleanID && e.item.SenderName != cleanName {
			e.item.SenderName = cleanName
			changed = true
		}
		if len(e.item.TargetPeerIDs) > 0 && len(e.item.TargetPeerNames) == len(e.item.TargetPeerIDs) {
			for i, tid := range e.item.TargetPeerIDs {
				if tid == cleanID && e.item.TargetPeerNames[i] != cleanName {
					e.item.TargetPeerNames[i] = cleanName
					changed = true
				}
			}
		}
		if changed {
			updated++
		}
	}
	return updated
}

// ListVisible returns all non-expired, non-deleted items visible to peerID in room, newest first.
func (s *Store) ListVisible(room, peerID string) []TempItem {
	now := time.Now().UTC()
	var toRemoveFiles []string
	var removedEvents []removedEvent

	s.mu.Lock()
	expFiles, expEvents := s.purgeExpiredLocked(now)
	toRemoveFiles = append(toRemoveFiles, expFiles...)
	removedEvents = append(removedEvents, expEvents...)

	out := make([]TempItem, 0)
	for _, e := range s.entries {
		if e.deleted || e.item.Room != room {
			continue
		}
		if !e.item.IsVisibleTo(peerID) {
			continue
		}
		out = append(out, e.item)
	}
	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)

	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out
}

// GetByCode finds a valid item by its 6-character pickup code.
func (s *Store) GetByCode(code string) (*TempItem, error) {
	norm := strings.ToUpper(strings.TrimSpace(code))
	if norm == "" {
		return nil, ErrNotFound
	}
	now := time.Now().UTC()

	var toRemoveFiles []string
	var removedEvents []removedEvent

	s.mu.Lock()
	id, ok := s.byCode[norm]
	if !ok {
		s.mu.Unlock()
		return nil, ErrNotFound
	}
	e, exists := s.entries[id]
	if !exists || e.deleted {
		delete(s.byCode, norm)
		s.mu.Unlock()
		return nil, ErrNotFound
	}
	if !now.Before(e.item.ExpiresAt) {
		file, ev := s.markDeletedLocked(e, "expired")
		if file != "" {
			toRemoveFiles = append(toRemoveFiles, file)
		}
		if ev != nil {
			removedEvents = append(removedEvents, *ev)
		}
		used, max := s.usedStorage, s.maxStorage
		s.mu.Unlock()
		s.finishDiskAndEvents(toRemoveFiles, removedEvents, used, max, len(toRemoveFiles) > 0)
		return nil, ErrExpired
	}
	item := e.item
	s.mu.Unlock()
	return &item, nil
}

// AcquireFileForDownload pins a stored file for streaming download and returns a release closure.
func (s *Store) AcquireFileForDownload(id string) (*TempItem, string, func(completed bool), error) {
	now := time.Now().UTC()
	var expiredFile string
	var expiredEvent *removedEvent

	s.mu.Lock()
	e, ok := s.entries[id]
	if !ok || e.deleted {
		s.mu.Unlock()
		return nil, "", nil, ErrNotFound
	}
	if !now.Before(e.item.ExpiresAt) {
		expiredFile, expiredEvent = s.markDeletedLocked(e, "expired")
		used, max := s.usedStorage, s.maxStorage
		s.mu.Unlock()
		var files []string
		var events []removedEvent
		if expiredFile != "" {
			files = append(files, expiredFile)
		}
		if expiredEvent != nil {
			events = append(events, *expiredEvent)
		}
		s.finishDiskAndEvents(files, events, used, max, len(files) > 0)
		return nil, "", nil, ErrExpired
	}
	if e.item.Kind != "file" {
		s.mu.Unlock()
		return nil, "", nil, ErrNotAFile
	}

	e.activeDownloads++
	itemCopy := e.item
	filePath := e.filePath
	s.mu.Unlock()

	var once sync.Once
	release := func(completed bool) {
		once.Do(func() {
			s.releaseDownload(id, completed)
		})
	}
	return &itemCopy, filePath, release, nil
}

func (s *Store) releaseDownload(id string, completed bool) {
	var removePath string
	var removed *removedEvent
	var updated *TempItem
	storageChanged := false

	s.mu.Lock()
	e, ok := s.entries[id]
	if !ok {
		s.mu.Unlock()
		return
	}
	if e.activeDownloads > 0 {
		e.activeDownloads--
	}

	if completed && !e.deleted {
		e.item.DownloadCount++
		if e.item.MaxDownloads > 0 && e.item.DownloadCount >= e.item.MaxDownloads {
			removePath, removed = s.markDeletedLocked(e, "burned")
			if removePath != "" {
				storageChanged = true
			}
		} else {
			cp := e.item
			updated = &cp
		}
	} else if e.deleted && e.activeDownloads == 0 {
		// Previously marked deleted while download was in flight; clean up disk now.
		if e.item.Kind == "file" && e.filePath != "" {
			removePath = e.filePath
			s.usedStorage -= e.item.Size
			if s.usedStorage < 0 {
				s.usedStorage = 0
			}
			storageChanged = true
		}
		delete(s.entries, e.item.ID)
	}

	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	if removePath != "" {
		_ = os.Remove(removePath)
	}
	if removed != nil && s.callbacks.OnItemRemoved != nil {
		s.callbacks.OnItemRemoved(removed.item, removed.reason)
	}
	if updated != nil && s.callbacks.OnItemUpdated != nil {
		s.callbacks.OnItemUpdated(*updated)
	}
	if storageChanged && s.callbacks.OnStorageUpdated != nil {
		s.callbacks.OnStorageUpdated(used, max)
	}
}

// Delete removes a temporary item immediately (or defers file unlink until active downloads finish).
// Only the sender (via matching deleteToken or sender peerID) is authorized to delete.
func (s *Store) Delete(id, room, deleteToken, peerID string) error {
	var removePath string
	var removed *removedEvent

	cleanToken := strings.TrimSpace(deleteToken)
	cleanPeerID := strings.TrimSpace(peerID)

	s.mu.Lock()
	e, ok := s.entries[id]
	if !ok || e.deleted {
		s.mu.Unlock()
		return ErrNotFound
	}
	if room != "" && e.item.Room != room {
		s.mu.Unlock()
		return ErrNotFound
	}

	authorized := false
	if cleanToken != "" && e.deleteToken != "" && subtle.ConstantTimeCompare([]byte(e.deleteToken), []byte(cleanToken)) == 1 {
		authorized = true
	} else if cleanPeerID != "" && e.item.SenderID != "" && e.item.SenderID == cleanPeerID {
		authorized = true
	}
	if !authorized {
		s.mu.Unlock()
		return ErrForbidden
	}

	removePath, removed = s.markDeletedLocked(e, "deleted")
	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	var files []string
	var events []removedEvent
	if removePath != "" {
		files = append(files, removePath)
	}
	if removed != nil {
		events = append(events, *removed)
	}
	s.finishDiskAndEvents(files, events, used, max, len(files) > 0)
	return nil
}

// CleanupExpired runs a single expiration sweep.
func (s *Store) CleanupExpired() int {
	now := time.Now().UTC()
	s.mu.Lock()
	files, events := s.purgeExpiredLocked(now)
	used, max := s.usedStorage, s.maxStorage
	s.mu.Unlock()

	s.finishDiskAndEvents(files, events, used, max, len(files) > 0)
	return len(events)
}

// StartCleanupLoop periodically removes expired files and text snippets until ctx is cancelled.
func (s *Store) StartCleanupLoop(ctx context.Context, interval time.Duration) {
	ticker := time.NewTicker(interval)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.CleanupExpired()
			}
		}
	}()
}

// Close cleans all temporary files if requested during graceful shutdown.
func (s *Store) Close() {
	s.mu.Lock()
	paths := make([]string, 0, len(s.entries))
	for _, e := range s.entries {
		if e.filePath != "" {
			paths = append(paths, e.filePath)
		}
	}
	s.entries = make(map[string]*storedEntry)
	s.byCode = make(map[string]string)
	s.usedStorage = 0
	s.mu.Unlock()

	for _, p := range paths {
		_ = os.Remove(p)
	}
}

type removedEvent struct {
	item   TempItem
	reason string
}

func (s *Store) clampTTL(ttl time.Duration) time.Duration {
	if ttl <= 0 {
		return s.defaultTTL
	}
	if ttl < time.Minute {
		return time.Minute
	}
	if ttl > s.maxTTL {
		return s.maxTTL
	}
	return ttl
}

func (s *Store) purgeExpiredLocked(now time.Time) ([]string, []removedEvent) {
	var files []string
	var events []removedEvent
	for _, e := range s.entries {
		if e.deleted {
			continue
		}
		if !now.Before(e.item.ExpiresAt) {
			file, ev := s.markDeletedLocked(e, "expired")
			if file != "" {
				files = append(files, file)
			}
			if ev != nil {
				events = append(events, *ev)
			}
		}
	}
	return files, events
}

func (s *Store) evictForSpaceLocked(needed int64) ([]string, []removedEvent, bool) {
	candidates := make([]*storedEntry, 0)
	for _, e := range s.entries {
		if e.deleted || e.item.Kind != "file" || e.activeDownloads > 0 {
			continue
		}
		candidates = append(candidates, e)
	}
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].item.CreatedAt.Before(candidates[j].item.CreatedAt)
	})

	var files []string
	var events []removedEvent
	for _, e := range candidates {
		if s.usedStorage+needed <= s.maxStorage {
			break
		}
		file, ev := s.markDeletedLocked(e, "evicted")
		if file != "" {
			files = append(files, file)
		}
		if ev != nil {
			events = append(events, *ev)
		}
	}
	return files, events, s.usedStorage+needed <= s.maxStorage
}

func (s *Store) enforceRoomTextLimitLocked(room string, keep int) []removedEvent {
	texts := make([]*storedEntry, 0)
	for _, e := range s.entries {
		if e.deleted || e.item.Kind != "text" || e.item.Room != room {
			continue
		}
		texts = append(texts, e)
	}
	if len(texts) <= keep {
		return nil
	}
	sort.Slice(texts, func(i, j int) bool {
		return texts[i].item.CreatedAt.Before(texts[j].item.CreatedAt)
	})
	var events []removedEvent
	toDrop := len(texts) - keep
	for i := 0; i < toDrop; i++ {
		_, ev := s.markDeletedLocked(texts[i], "evicted")
		if ev != nil {
			events = append(events, *ev)
		}
	}
	return events
}

func (s *Store) markDeletedLocked(e *storedEntry, reason string) (string, *removedEvent) {
	if e.deleted {
		return "", nil
	}
	e.deleted = true
	delete(s.byCode, e.item.Code)
	ev := &removedEvent{item: e.item, reason: reason}

	if e.item.Kind != "file" {
		delete(s.entries, e.item.ID)
		return "", ev
	}
	if e.activeDownloads > 0 {
		// Defer physical deletion and quota reclamation until active downloads end.
		return "", ev
	}

	path := e.filePath
	s.usedStorage -= e.item.Size
	if s.usedStorage < 0 {
		s.usedStorage = 0
	}
	delete(s.entries, e.item.ID)
	return path, ev
}

func (s *Store) finishDiskAndEvents(files []string, events []removedEvent, used, max int64, storageChanged bool) {
	for _, p := range files {
		_ = os.Remove(p)
	}
	if s.callbacks.OnItemRemoved != nil {
		for _, ev := range events {
			s.callbacks.OnItemRemoved(ev.item, ev.reason)
		}
	}
	if storageChanged && s.callbacks.OnStorageUpdated != nil {
		s.callbacks.OnStorageUpdated(used, max)
	}
}

func (s *Store) generateUniqueCodeLocked() string {
	for attempt := 0; attempt < 32; attempt++ {
		code := randomShortCode(shortCodeLength)
		if _, exists := s.byCode[code]; !exists {
			return code
		}
	}
	return randomShortCode(shortCodeLength + 2)
}

func copyWithContextAndLimit(ctx context.Context, dst io.Writer, src io.Reader, limit int64) (int64, bool, error) {
	buf := make([]byte, 64*1024)
	var total int64
	for {
		if err := ctx.Err(); err != nil {
			return total, false, err
		}
		n, rerr := src.Read(buf)
		if n > 0 {
			total += int64(n)
			if limit > 0 && total > limit {
				return total, true, nil
			}
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return total, false, werr
			}
		}
		if rerr == io.EOF {
			return total, false, nil
		}
		if rerr != nil {
			return total, false, rerr
		}
	}
}

func cleanDirContents(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		_ = os.RemoveAll(filepath.Join(dir, entry.Name()))
	}
	return nil
}

// SanitizeFileName removes path separators and control characters from a filename.
func SanitizeFileName(raw string) string {
	s := strings.TrimSpace(raw)
	if idx := strings.LastIndexAny(s, `/\`); idx >= 0 {
		s = s[idx+1:]
	}
	s = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 || r == '/' || r == '\\' {
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if s == "" || s == "." || s == ".." {
		return "unnamed-file"
	}
	runes := []rune(s)
	if len(runes) > 200 {
		runes = runes[:200]
	}
	return string(runes)
}

// ContentDispositionHeader returns a safe RFC 5987 Content-Disposition attachment header.
func ContentDispositionHeader(fileName string) string {
	clean := SanitizeFileName(fileName)
	var asciiFallback strings.Builder
	for _, r := range clean {
		if r >= 32 && r <= 126 && r != '"' && r != '\\' && r != ';' {
			asciiFallback.WriteRune(r)
		} else {
			asciiFallback.WriteByte('_')
		}
	}
	fallback := strings.TrimSpace(asciiFallback.String())
	if fallback == "" {
		fallback = "download"
	}
	encoded := url.PathEscape(clean)
	return fmt.Sprintf(`attachment; filename="%s"; filename*=UTF-8''%s`, fallback, encoded)
}

func summarizeTextTitle(content string) string {
	firstLine := strings.TrimSpace(strings.Split(content, "\n")[0])
	if firstLine == "" {
		return "文本片段"
	}
	runes := []rune(firstLine)
	if len(runes) > 48 {
		return string(runes[:48]) + "…"
	}
	return firstLine
}

func generateID(prefix string) string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

func generateToken() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func normalizeVisibility(raw string, hasTargets bool) string {
	if hasTargets {
		return VisibilityTargeted
	}
	if strings.EqualFold(strings.TrimSpace(raw), VisibilityCode) {
		return VisibilityCode
	}
	return VisibilityPublic
}

func randomShortCode(length int) string {
	out := make([]byte, length)
	max := big.NewInt(int64(len(shortCodeAlphabet)))
	for i := 0; i < length; i++ {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			out[i] = shortCodeAlphabet[0]
			continue
		}
		out[i] = shortCodeAlphabet[n.Int64()]
	}
	return string(out)
}

func normalizePeerIDList(single string, list []string) []string {
	seen := make(map[string]struct{}, len(list)+1)
	out := make([]string, 0, len(list)+1)
	add := func(raw string) {
		v := strings.TrimSpace(raw)
		if v == "" {
			return
		}
		if _, ok := seen[v]; !ok {
			seen[v] = struct{}{}
			out = append(out, v)
		}
	}
	add(single)
	for _, id := range list {
		add(id)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

