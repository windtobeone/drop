package pipe

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"drop/internal/storage"
)

const (
	uploadWaitTimeout   = 30 * time.Second
	streamIdleTimeout   = 60 * time.Second
	pipeBufferSize      = 256 * 1024
	progressInterval    = 250 * time.Millisecond
	MaxSessions         = 256
	MaxPendingPerSender = 32
)

var (
	ErrNotFound        = errors.New("pipe session not found")
	ErrForbidden       = errors.New("unauthorized pipe operation")
	ErrInvalidState    = errors.New("pipe session is not in a valid state")
	ErrFileTooLarge    = errors.New("file exceeds max file size")
	ErrUploadTimeout   = errors.New("timed out waiting for sender upload stream")
	ErrCancelled       = errors.New("pipe transfer cancelled")
	ErrSizeMismatch    = errors.New("uploaded stream size did not match declared file size")
	ErrTooManySessions = errors.New("too many active pipe sessions")
)

// Offer represents the public metadata of a zero-disk direct pipe transfer.
type Offer struct {
	ID             string    `json:"id"`
	Room           string    `json:"room"`
	SenderID       string    `json:"senderId"`
	SenderName     string    `json:"senderName"`
	TargetPeerID   string    `json:"targetPeerId"`
	TargetPeerName string    `json:"targetPeerName"`
	FileName       string    `json:"fileName"`
	FileSize       int64     `json:"fileSize"`
	MimeType       string    `json:"mimeType"`
	Status         string    `json:"status"`
	CreatedAt      time.Time `json:"createdAt"`
	ExpiresAt      time.Time `json:"expiresAt"`
}

// CreateParams holds parameters for initiating a direct pipe transfer.
type CreateParams struct {
	Room           string
	SenderID       string
	SenderName     string
	TargetPeerID   string
	TargetPeerName string
	FileName       string
	FileSize       int64
	MimeType       string
}

// CreatedOffer includes the offer and the separate sender/receiver capability tokens.
type CreatedOffer struct {
	Offer         Offer
	UploadToken   string
	DownloadToken string
}

// Callbacks bridges pipe lifecycle events to WebSocket notifications.
type Callbacks struct {
	OnReady     func(offer Offer, uploadURL string)
	OnProgress  func(offer Offer, bytesTransferred, totalBytes int64)
	OnCompleted func(offer Offer, bytesTransferred int64)
	OnRejected  func(offer Offer, reason string)
	OnClosed    func(offer Offer, status, reason string)
}

type session struct {
	mu            sync.Mutex
	offer         Offer
	uploadToken   string
	downloadToken string

	pr             *io.PipeReader
	pw             *io.PipeWriter
	acceptTimer    *time.Timer
	uploadReadyCh  chan struct{}
	downloadDoneCh chan error
	cancelCh       chan struct{}
	cancelOnce     sync.Once
	downloadOnce   sync.Once
	finalized      bool
}

func (s *session) cancel() {
	s.cancelOnce.Do(func() {
		close(s.cancelCh)
	})
}

func (s *session) finishDownload(err error) {
	s.downloadOnce.Do(func() {
		s.downloadDoneCh <- err
		close(s.downloadDoneCh)
	})
}

// Manager coordinates zero-disk in-memory direct HTTP streaming sessions.
type Manager struct {
	maxFileSize int64
	pipeTimeout time.Duration
	callbacks   Callbacks

	mu       sync.RWMutex
	sessions map[string]*session
}

// NewManager creates a new PipeManager.
func NewManager(maxFileSize int64, pipeTimeout time.Duration, cb Callbacks) *Manager {
	return &Manager{
		maxFileSize: maxFileSize,
		pipeTimeout: pipeTimeout,
		callbacks:   cb,
		sessions:    make(map[string]*session),
	}
}

// CreateOffer registers a new direct pipe transfer offer in waiting_accept state.
func (m *Manager) CreateOffer(params CreateParams) (*CreatedOffer, error) {
	if params.FileSize < 0 {
		return nil, errors.New("invalid file size")
	}
	if m.maxFileSize > 0 && params.FileSize > m.maxFileSize {
		return nil, ErrFileTooLarge
	}

	now := time.Now().UTC()
	id := "pipe_" + randomHex(8)
	uploadToken := randomHex(32)
	downloadToken := randomHex(32)

	mimeType := strings.TrimSpace(params.MimeType)
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}

	offer := Offer{
		ID:             id,
		Room:           params.Room,
		SenderID:       params.SenderID,
		SenderName:     params.SenderName,
		TargetPeerID:   params.TargetPeerID,
		TargetPeerName: params.TargetPeerName,
		FileName:       storage.SanitizeFileName(params.FileName),
		FileSize:       params.FileSize,
		MimeType:       mimeType,
		Status:         "waiting_accept",
		CreatedAt:      now,
		ExpiresAt:      now.Add(m.pipeTimeout),
	}

	sess := &session{
		offer:          offer,
		uploadToken:    uploadToken,
		downloadToken:  downloadToken,
		uploadReadyCh:  make(chan struct{}),
		downloadDoneCh: make(chan error, 1),
		cancelCh:       make(chan struct{}),
	}
	m.mu.Lock()
	if len(m.sessions) >= MaxSessions {
		m.mu.Unlock()
		return nil, ErrTooManySessions
	}
	pendingBySender := 0
	for _, s := range m.sessions {
		s.mu.Lock()
		if !s.finalized && s.offer.SenderID == params.SenderID && s.offer.Status == "waiting_accept" {
			pendingBySender++
		}
		s.mu.Unlock()
	}
	if pendingBySender >= MaxPendingPerSender {
		m.mu.Unlock()
		return nil, ErrTooManySessions
	}
	m.sessions[id] = sess
	sess.acceptTimer = time.AfterFunc(m.pipeTimeout, func() {
		m.terminate(id, "cancelled", "等待对方确认超时")
	})
	m.mu.Unlock()

	return &CreatedOffer{
		Offer:         offer,
		UploadToken:   uploadToken,
		DownloadToken: downloadToken,
	}, nil
}

// Reject lets the target peer reject a pending pipe offer.
func (m *Manager) Reject(id, peerID string) error {
	sess := m.getSession(id)
	if sess == nil {
		return ErrNotFound
	}

	sess.mu.Lock()
	if sess.offer.TargetPeerID != peerID {
		sess.mu.Unlock()
		return ErrForbidden
	}
	if sess.offer.Status != "waiting_accept" || sess.finalized {
		sess.mu.Unlock()
		return ErrInvalidState
	}
	if sess.acceptTimer != nil {
		sess.acceptTimer.Stop()
	}
	sess.offer.Status = "rejected"
	sess.finalized = true
	snap := sess.offer
	sess.mu.Unlock()

	sess.cancel()
	sess.finishDownload(ErrCancelled)
	m.removeSession(id)

	if m.callbacks.OnRejected != nil {
		m.callbacks.OnRejected(snap, "对方拒绝了直通传输")
	}
	return nil
}

// Cancel allows either sender or receiver to abort an active pipe session.
func (m *Manager) Cancel(id, peerID string) error {
	sess := m.getSession(id)
	if sess == nil {
		return ErrNotFound
	}

	sess.mu.Lock()
	if peerID == "" || (sess.offer.SenderID != peerID && sess.offer.TargetPeerID != peerID) {
		sess.mu.Unlock()
		return ErrForbidden
	}
	reason := "传输已取消"
	if peerID == sess.offer.SenderID {
		reason = "发送方取消了直通传输"
	} else if peerID == sess.offer.TargetPeerID {
		reason = "接收方取消了直通传输"
	}
	sess.mu.Unlock()

	m.terminate(id, "cancelled", reason)
	return nil
}

// CancelWaitingByPeer cleans up unstarted pipe offers when a peer disconnects from WebSocket.
// Sessions already in active HTTP streaming continue until their HTTP streams finish or drop.
func (m *Manager) CancelWaitingByPeer(peerID string) {
	m.mu.RLock()
	var ids []string
	for id, s := range m.sessions {
		s.mu.Lock()
		isParticipant := s.offer.SenderID == peerID || s.offer.TargetPeerID == peerID
		notStreaming := s.offer.Status == "waiting_accept" || s.offer.Status == "waiting_upload"
		s.mu.Unlock()
		if isParticipant && notStreaming {
			ids = append(ids, id)
		}
	}
	m.mu.RUnlock()

	for _, id := range ids {
		m.terminate(id, "cancelled", "对方已离线")
	}
}

// CloseAll terminates all active pipe sessions on graceful server shutdown.
func (m *Manager) CloseAll() {
	m.mu.RLock()
	ids := make([]string, 0, len(m.sessions))
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.RUnlock()

	for _, id := range ids {
		m.terminate(id, "cancelled", "服务正在关闭")
	}
}

// PeekOffer validates the download token and returns offer metadata without
// modifying state or triggering OnReady (used by non-consuming HEAD probes).
func (m *Manager) PeekOffer(id, token string) (Offer, error) {
	sess := m.getSession(id)
	if sess == nil {
		return Offer{}, ErrNotFound
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()
	if token == "" || subtle.ConstantTimeCompare([]byte(sess.downloadToken), []byte(token)) != 1 {
		return Offer{}, ErrForbidden
	}
	if sess.finalized || (sess.offer.Status != "waiting_accept" && sess.offer.Status != "waiting_upload") {
		return Offer{}, ErrInvalidState
	}
	return sess.offer, nil
}

// ServeDownload attaches the receiver's HTTP response to the memory pipe and signals the sender.
func (m *Manager) ServeDownload(ctx context.Context, id, token string, w http.ResponseWriter) error {
	sess := m.getSession(id)
	if sess == nil {
		return ErrNotFound
	}

	sess.mu.Lock()
	if token == "" || subtle.ConstantTimeCompare([]byte(sess.downloadToken), []byte(token)) != 1 {
		sess.mu.Unlock()
		return ErrForbidden
	}
	if sess.offer.Status != "waiting_accept" || sess.finalized {
		sess.mu.Unlock()
		return ErrInvalidState
	}
	if sess.acceptTimer != nil {
		sess.acceptTimer.Stop()
	}

	pr, pw := io.Pipe()
	sess.pr = pr
	sess.pw = pw
	sess.offer.Status = "waiting_upload"
	snap := sess.offer
	uploadURL := "/api/pipes/" + id + "/upload?token=" + sess.uploadToken
	sess.mu.Unlock()

	// Always unblock any waiting ServeUpload if ServeDownload exits early.
	defer sess.finishDownload(ErrCancelled)

	// Refresh accept timeout for sibling pending offers between the same peers
	// so multi-file batches do not expire while earlier files are streaming.
	m.extendPeerWaitingOffers(snap.SenderID, snap.TargetPeerID, id)

	if m.callbacks.OnReady != nil {
		m.callbacks.OnReady(snap, uploadURL)
	}

	waitTimer := time.NewTimer(uploadWaitTimeout)
	defer waitTimer.Stop()

	select {
	case <-sess.uploadReadyCh:
	case <-waitTimer.C:
		m.terminate(id, "cancelled", "等待发送端开始推流超时")
		return ErrUploadTimeout
	case <-sess.cancelCh:
		return ErrCancelled
	case <-ctx.Done():
		m.terminate(id, "cancelled", "接收端已断开连接")
		return ctx.Err()
	}

	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(streamIdleTimeout))
	defer func() {
		// Clear custom write deadline after watcher exits so Keep-Alive reuse is never poisoned.
		_ = rc.SetWriteDeadline(time.Time{})
	}()

	// Sender is connected and ready to stream; write download headers now.
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", storage.ContentDispositionHeader(snap.FileName))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	if snap.FileSize >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(snap.FileSize, 10))
	}
	w.WriteHeader(http.StatusOK)

	flusher, canFlush := w.(http.Flusher)
	if canFlush {
		flusher.Flush()
	}

	stopWatch := make(chan struct{})
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		select {
		case <-ctx.Done():
			_ = pr.CloseWithError(ctx.Err())
			_ = rc.SetWriteDeadline(time.Now())
		case <-sess.cancelCh:
			_ = pr.CloseWithError(ErrCancelled)
			_ = rc.SetWriteDeadline(time.Now())
		case <-stopWatch:
		}
	}()
	defer func() {
		close(stopWatch)
		<-watchDone
	}()

	buf := make([]byte, pipeBufferSize)
	var transferred int64
	lastProgress := time.Now()
	lastDeadline := time.Now()
	var streamErr error

	for {
		n, rerr := pr.Read(buf)
		if n > 0 {
			if time.Since(lastDeadline) >= 2*time.Second {
				lastDeadline = time.Now()
				_ = rc.SetWriteDeadline(time.Now().Add(streamIdleTimeout))
			}
			wn, werr := w.Write(buf[:n])
			transferred += int64(wn)
			if werr != nil {
				streamErr = werr
				_ = pr.CloseWithError(werr)
				break
			}
			if canFlush && time.Since(lastProgress) >= progressInterval {
				flusher.Flush()
			}
			if m.callbacks.OnProgress != nil && time.Since(lastProgress) >= progressInterval {
				lastProgress = time.Now()
				m.callbacks.OnProgress(snap, transferred, snap.FileSize)
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			streamErr = rerr
			break
		}
	}

	if canFlush && streamErr == nil {
		flusher.Flush()
	}

	if streamErr == nil && (snap.FileSize <= 0 || transferred == snap.FileSize) {
		var shouldNotify bool
		sess.mu.Lock()
		if !sess.finalized {
			sess.offer.Status = "completed"
			sess.finalized = true
			snap = sess.offer
			shouldNotify = true
		}
		sess.mu.Unlock()

		sess.finishDownload(nil)
		m.removeSession(id)

		if shouldNotify && m.callbacks.OnCompleted != nil {
			m.callbacks.OnCompleted(snap, transferred)
		}
		return nil
	}

	if streamErr == nil {
		streamErr = ErrSizeMismatch
	}
	_ = pr.CloseWithError(streamErr)
	sess.finishDownload(streamErr)

	reason := "直通传输中断"
	if errors.Is(streamErr, context.Canceled) {
		reason = "连接已断开"
	} else if errors.Is(streamErr, ErrCancelled) {
		reason = "传输已取消"
	} else if errors.Is(streamErr, ErrFileTooLarge) {
		reason = "文件超出单文件大小上限"
	}
	m.terminate(id, "failed", reason)
	return streamErr
}

// ServeUpload streams the sender's HTTP request body directly into the memory pipe.
func (m *Manager) ServeUpload(ctx context.Context, id, token string, body io.Reader, rc ...*http.ResponseController) (int64, error) {
	sess := m.getSession(id)
	if sess == nil {
		return 0, ErrNotFound
	}

	sess.mu.Lock()
	if token == "" || subtle.ConstantTimeCompare([]byte(sess.uploadToken), []byte(token)) != 1 {
		sess.mu.Unlock()
		return 0, ErrForbidden
	}
	if sess.offer.Status != "waiting_upload" || sess.finalized || sess.pw == nil {
		sess.mu.Unlock()
		return 0, ErrInvalidState
	}
	sess.offer.Status = "streaming"
	pw := sess.pw
	declaredSize := sess.offer.FileSize
	close(sess.uploadReadyCh)
	sess.mu.Unlock()

	var respCtrl *http.ResponseController
	if len(rc) > 0 && rc[0] != nil {
		respCtrl = rc[0]
		_ = respCtrl.SetReadDeadline(time.Now().Add(streamIdleTimeout))
		defer func() {
			// Clear custom read deadline after watcher exits so Keep-Alive reuse is never poisoned.
			_ = respCtrl.SetReadDeadline(time.Time{})
		}()
	}

	stopWatch := make(chan struct{})
	watchDone := make(chan struct{})
	go func() {
		defer close(watchDone)
		select {
		case <-ctx.Done():
			_ = pw.CloseWithError(ctx.Err())
			if respCtrl != nil {
				_ = respCtrl.SetReadDeadline(time.Now())
			}
		case <-sess.cancelCh:
			_ = pw.CloseWithError(ErrCancelled)
			if respCtrl != nil {
				_ = respCtrl.SetReadDeadline(time.Now())
			}
		case <-stopWatch:
		}
	}()
	defer func() {
		close(stopWatch)
		<-watchDone
	}()

	buf := make([]byte, pipeBufferSize)
	var written int64
	lastDeadline := time.Now()
	var copyErr error

	for {
		n, rerr := body.Read(buf)
		if n > 0 {
			if respCtrl != nil && time.Since(lastDeadline) >= 2*time.Second {
				lastDeadline = time.Now()
				_ = respCtrl.SetReadDeadline(time.Now().Add(streamIdleTimeout))
			}
			written += int64(n)
			if m.maxFileSize > 0 && written > m.maxFileSize {
				copyErr = ErrFileTooLarge
				_ = pw.CloseWithError(ErrFileTooLarge)
				break
			}
			if declaredSize >= 0 && written > declaredSize {
				copyErr = ErrSizeMismatch
				_ = pw.CloseWithError(ErrSizeMismatch)
				break
			}
			if _, werr := pw.Write(buf[:n]); werr != nil {
				copyErr = werr
				break
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			copyErr = rerr
			_ = pw.CloseWithError(rerr)
			break
		}
	}

	if copyErr == nil {
		if declaredSize >= 0 && written != declaredSize {
			copyErr = ErrSizeMismatch
			_ = pw.CloseWithError(ErrSizeMismatch)
		} else {
			_ = pw.Close()
		}
	}

	var downloadErr error
	select {
	case downloadErr = <-sess.downloadDoneCh:
	case <-ctx.Done():
		downloadErr = ctx.Err()
	}
	if copyErr != nil {
		return written, copyErr
	}
	return written, downloadErr
}

func (m *Manager) extendPeerWaitingOffers(senderID, targetPeerID, excludeID string) {
	m.mu.RLock()
	pending := make([]*session, 0, len(m.sessions))
	for id, s := range m.sessions {
		if id == excludeID {
			continue
		}
		pending = append(pending, s)
	}
	m.mu.RUnlock()

	now := time.Now().UTC()
	for _, s := range pending {
		s.mu.Lock()
		if !s.finalized &&
			s.offer.Status == "waiting_accept" &&
			s.offer.SenderID == senderID &&
			s.offer.TargetPeerID == targetPeerID &&
			s.acceptTimer != nil {
			s.acceptTimer.Reset(m.pipeTimeout)
			s.offer.ExpiresAt = now.Add(m.pipeTimeout)
		}
		s.mu.Unlock()
	}
}

func (m *Manager) terminate(id, status, reason string) {
	sess := m.getSession(id)
	if sess == nil {
		return
	}

	var shouldNotify bool
	var snap Offer
	var pr *io.PipeReader
	var pw *io.PipeWriter

	sess.mu.Lock()
	if sess.acceptTimer != nil {
		sess.acceptTimer.Stop()
	}
	if !sess.finalized {
		sess.offer.Status = status
		sess.finalized = true
		snap = sess.offer
		shouldNotify = true
	}
	pr = sess.pr
	pw = sess.pw
	sess.mu.Unlock()

	sess.cancel()
	if pw != nil {
		_ = pw.CloseWithError(ErrCancelled)
	}
	if pr != nil {
		_ = pr.CloseWithError(ErrCancelled)
	}
	sess.finishDownload(ErrCancelled)
	m.removeSession(id)

	if shouldNotify && m.callbacks.OnClosed != nil {
		m.callbacks.OnClosed(snap, status, reason)
	}
}

func (m *Manager) getSession(id string) *session {
	m.mu.RLock()
	s := m.sessions[id]
	m.mu.RUnlock()
	return s
}

func (m *Manager) removeSession(id string) {
	m.mu.Lock()
	delete(m.sessions, id)
	m.mu.Unlock()
}

func randomHex(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return hex.EncodeToString(b)
}

