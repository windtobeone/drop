package hub

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	writeWait           = 10 * time.Second
	pongWait            = 60 * time.Second
	pingPeriod          = 25 * time.Second
	maxMessageSize      = 16 * 1024
	reconnectGraceTTL   = 5 * time.Minute
	maxDisconnectedCap  = 2048
	MaxConnections      = 500
	MaxConnectionsPerIP = 32
	renameLimitWindow   = 10 * time.Second
	renameLimitMax      = 5
)

var ErrTooManyConnections = errors.New("too many active websocket connections")

// PeerInfo matches the API contract for an online peer.
type PeerInfo struct {
	ID          string    `json:"id"`
	DisplayName string    `json:"displayName"`
	DeviceType  string    `json:"deviceType"`
	DeviceLabel string    `json:"deviceLabel"`
	Room        string    `json:"room"`
	JoinedAt    time.Time `json:"joinedAt"`
}

// Envelope is the uniform JSON frame for WebSocket messages.
type Envelope struct {
	Type    string `json:"type"`
	Payload any    `json:"payload"`
}

// Client represents a single active WebSocket peer connection.
type Client struct {
	hub       *Hub
	conn      *websocket.Conn
	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once
	peerToken string
	clientIP  string

	renameWindowStart time.Time
	renameCount       int

	mu   sync.RWMutex
	info PeerInfo
}

// Info returns a snapshot of the client's PeerInfo.
func (c *Client) Info() PeerInfo {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.info
}

// PeerToken returns the private session secret owned exclusively by this connection.
func (c *Client) PeerToken() string {
	return c.peerToken
}

// SetDisplayName updates the client's display name safely.
func (c *Client) SetDisplayName(name string) PeerInfo {
	c.mu.Lock()
	c.info.DisplayName = name
	out := c.info
	c.mu.Unlock()
	return out
}

func (c *Client) closeDone() {
	c.closeOnce.Do(func() {
		close(c.done)
	})
}

// enqueue delivers a frame without ever sending on a closed channel (race-free).
func (c *Client) enqueue(data []byte) {
	select {
	case <-c.done:
		return
	default:
	}

	select {
	case <-c.done:
		return
	case c.send <- data:
	default:
		// Slow consumer; close socket so client reconnects cleanly with a fresh snapshot.
		c.closeDone()
		_ = c.conn.Close()
	}
}

func (c *Client) readPump() {
	defer func() {
		c.hub.Unregister(c)
		_ = c.conn.Close()
	}()

	c.conn.SetReadLimit(maxMessageSize)
	_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	for {
		_, raw, err := c.conn.ReadMessage()
		if err != nil {
			break
		}
		var req struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			continue
		}

		switch req.Type {
		case "ping":
			_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
			c.hub.sendRaw(c, "pong", map[string]any{})
		case "rename":
			now := time.Now()
			if now.Sub(c.renameWindowStart) >= renameLimitWindow {
				c.renameWindowStart = now
				c.renameCount = 0
			}
			if c.renameCount >= renameLimitMax {
				continue
			}
			c.renameCount++

			var body struct {
				DisplayName string `json:"displayName"`
			}
			if err := json.Unmarshal(req.Payload, &body); err != nil {
				continue
			}
			clean := SanitizeDisplayName(body.DisplayName)
			if clean == "" {
				continue
			}
			updated := c.SetDisplayName(clean)
			if cb := c.hub.getOnRename(); cb != nil {
				cb(updated)
			}
			c.hub.BroadcastRoom(updated.Room, "peer_updated", updated, "")
		}
	}
}

func (c *Client) writePump() {
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		_ = c.conn.Close()
	}()

	for {
		select {
		case <-c.done:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			_ = c.conn.WriteMessage(websocket.CloseMessage, []byte{})
			return
		case msg := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

type disconnectedPeer struct {
	token     string
	expiresAt time.Time
}

// Hub manages rooms and connected WebSocket peers.
type Hub struct {
	mu           sync.RWMutex
	rooms        map[string]map[string]*Client
	peers        map[string]*Client
	ipCounts     map[string]int
	disconnected map[string]disconnectedPeer
	onDisconnect func(peer PeerInfo)
	onRename     func(peer PeerInfo)
}

// NewHub initializes a new room and peer registry.
func NewHub() *Hub {
	return &Hub{
		rooms:        make(map[string]map[string]*Client),
		peers:        make(map[string]*Client),
		ipCounts:     make(map[string]int),
		disconnected: make(map[string]disconnectedPeer),
	}
}

// CanAccept reports whether a new WebSocket connection from clientIP is within global & per-IP limits.
func (h *Hub) CanAccept(clientIP string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if len(h.peers) >= MaxConnections {
		return false
	}
	if clientIP != "" && h.ipCounts[clientIP] >= MaxConnectionsPerIP {
		return false
	}
	return true
}

// SetOnDisconnect registers a callback fired when a peer disconnects.
func (h *Hub) SetOnDisconnect(fn func(peer PeerInfo)) {
	h.mu.Lock()
	h.onDisconnect = fn
	h.mu.Unlock()
}

// SetOnRename registers a callback fired when a peer updates its display name.
func (h *Hub) SetOnRename(fn func(peer PeerInfo)) {
	h.mu.Lock()
	h.onRename = fn
	h.mu.Unlock()
}

func (h *Hub) getOnRename() func(peer PeerInfo) {
	h.mu.RLock()
	fn := h.onRename
	h.mu.RUnlock()
	return fn
}

// VerifyPeerToken returns true iff peerID is online and token matches its private session token.
func (h *Hub) VerifyPeerToken(peerID, token string) bool {
	cleanID := strings.TrimSpace(peerID)
	cleanToken := strings.TrimSpace(token)
	if cleanID == "" || cleanToken == "" {
		return false
	}
	h.mu.RLock()
	client, ok := h.peers[cleanID]
	h.mu.RUnlock()
	if !ok || client.peerToken == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(client.peerToken), []byte(cleanToken)) == 1
}

// Register creates and attaches a new WebSocket client to a room.
// If buildWelcome is provided, the "welcome" frame is enqueued into client.send
// BEFORE the client becomes visible to room broadcasts, guaranteeing "welcome" is frame #1.
func (h *Hub) Register(
	conn *websocket.Conn,
	room, desiredName, deviceType, userAgent, preferredPeerID, preferredPeerToken, clientIP string,
	buildWelcome func(self PeerInfo, peerToken string, peers []PeerInfo) any,
) (*Client, []PeerInfo, error) {
	normRoom := NormalizeRoom(room)
	dtype, dlabel := ParseDeviceFromUA(userAgent, deviceType)
	cleanName := SanitizeDisplayName(desiredName)
	cleanPeerID := SanitizePeerID(preferredPeerID)
	cleanToken := strings.TrimSpace(preferredPeerToken)
	now := time.Now().UTC()

	h.mu.Lock()
	if len(h.peers) >= MaxConnections || (clientIP != "" && h.ipCounts[clientIP] >= MaxConnectionsPerIP) {
		h.mu.Unlock()
		return nil, nil, ErrTooManyConnections
	}
	h.pruneDisconnectedLocked(now)

	roomMap, ok := h.rooms[normRoom]
	if !ok {
		roomMap = make(map[string]*Client)
		h.rooms[normRoom] = roomMap
	}

	if cleanName == "" {
		existing := make(map[string]struct{}, len(roomMap))
		for _, peer := range roomMap {
			existing[peer.Info().DisplayName] = struct{}{}
		}
		for i := 0; i < 16; i++ {
			cand := GenerateDisplayName()
			if _, used := existing[cand]; !used {
				cleanName = cand
				break
			}
		}
		if cleanName == "" {
			cleanName = GenerateDisplayName()
		}
	}

	peerID := GeneratePeerID()
	peerToken := GeneratePeerToken()
	if cleanPeerID != "" && cleanToken != "" {
		if _, inUse := h.peers[cleanPeerID]; !inUse {
			if prev, hadPrev := h.disconnected[cleanPeerID]; hadPrev &&
				now.Before(prev.expiresAt) &&
				subtle.ConstantTimeCompare([]byte(prev.token), []byte(cleanToken)) == 1 {
				peerID = cleanPeerID
				peerToken = prev.token
				delete(h.disconnected, cleanPeerID)
			}
		}
	}

	info := PeerInfo{
		ID:          peerID,
		DisplayName: cleanName,
		DeviceType:  dtype,
		DeviceLabel: dlabel,
		Room:        normRoom,
		JoinedAt:    now,
	}

	client := &Client{
		hub:       h,
		conn:      conn,
		send:      make(chan []byte, 64),
		done:      make(chan struct{}),
		peerToken: peerToken,
		clientIP:  clientIP,
		info:      info,
	}

	peers := make([]PeerInfo, 0, len(roomMap)+1)
	for _, c := range roomMap {
		peers = append(peers, c.Info())
	}
	peers = append(peers, info)
	sort.Slice(peers, func(i, j int) bool {
		return peers[i].JoinedAt.Before(peers[j].JoinedAt)
	})

	// Enqueue welcome BEFORE registering in roomMap/h.peers so no broadcast can jump ahead of frame #1.
	if buildWelcome != nil {
		if raw, err := encodeEnvelope("welcome", buildWelcome(info, peerToken, peers)); err == nil {
			client.send <- raw
		}
	}

	roomMap[info.ID] = client
	h.peers[info.ID] = client
	if clientIP != "" {
		h.ipCounts[clientIP]++
	}
	h.mu.Unlock()

	h.BroadcastRoom(normRoom, "peer_joined", info, info.ID)
	return client, peers, nil
}

func (h *Hub) pruneDisconnectedLocked(now time.Time) {
	for id, rec := range h.disconnected {
		if !now.Before(rec.expiresAt) {
			delete(h.disconnected, id)
		}
	}
	if len(h.disconnected) > maxDisconnectedCap {
		// Drop arbitrary excess expired/oldest entries to bound memory.
		for id := range h.disconnected {
			delete(h.disconnected, id)
			if len(h.disconnected) <= maxDisconnectedCap/2 {
				break
			}
		}
	}
}

// StartClient launches the read and write goroutines for a registered client.
func (h *Hub) StartClient(client *Client) {
	go client.writePump()
	go client.readPump()
}

// Unregister removes a client and broadcasts peer_left.
func (h *Hub) Unregister(client *Client) {
	info := client.Info()
	now := time.Now().UTC()

	h.mu.Lock()
	existing, exists := h.peers[info.ID]
	if !exists || existing != client {
		h.mu.Unlock()
		client.closeDone()
		return
	}
	delete(h.peers, info.ID)
	if client.clientIP != "" {
		if h.ipCounts[client.clientIP] <= 1 {
			delete(h.ipCounts, client.clientIP)
		} else {
			h.ipCounts[client.clientIP]--
		}
	}
	if roomMap, ok := h.rooms[info.Room]; ok {
		if roomMap[info.ID] == client {
			delete(roomMap, info.ID)
		}
		if len(roomMap) == 0 {
			delete(h.rooms, info.Room)
		}
	}
	if client.peerToken != "" {
		h.pruneDisconnectedLocked(now)
		h.disconnected[info.ID] = disconnectedPeer{
			token:     client.peerToken,
			expiresAt: now.Add(reconnectGraceTTL),
		}
	}
	cb := h.onDisconnect
	h.mu.Unlock()

	client.closeDone()
	h.BroadcastRoom(info.Room, "peer_left", map[string]string{"id": info.ID}, info.ID)
	if cb != nil {
		cb(info)
	}
}

// GetPeer looks up an online peer by ID.
func (h *Hub) GetPeer(peerID string) (PeerInfo, bool) {
	h.mu.RLock()
	c, ok := h.peers[peerID]
	h.mu.RUnlock()
	if !ok {
		return PeerInfo{}, false
	}
	return c.Info(), true
}

// ListPeers returns all currently online peers in a room.
func (h *Hub) ListPeers(room string) []PeerInfo {
	normRoom := NormalizeRoom(room)
	h.mu.RLock()
	roomMap := h.rooms[normRoom]
	out := make([]PeerInfo, 0, len(roomMap))
	for _, c := range roomMap {
		out = append(out, c.Info())
	}
	h.mu.RUnlock()

	sort.Slice(out, func(i, j int) bool {
		return out[i].JoinedAt.Before(out[j].JoinedAt)
	})
	return out
}

// SendWelcome sends the initial snapshot frame to a newly connected client.
func (h *Hub) SendWelcome(client *Client, payload any) {
	h.sendRaw(client, "welcome", payload)
}

// SendToPeer sends an event envelope to a single peer if online.
func (h *Hub) SendToPeer(peerID, eventType string, payload any) bool {
	h.mu.RLock()
	client, ok := h.peers[peerID]
	h.mu.RUnlock()
	if !ok {
		return false
	}
	h.sendRaw(client, eventType, payload)
	return true
}

// BroadcastRoom sends an event to every peer in the room except excludePeerID.
func (h *Hub) BroadcastRoom(room, eventType string, payload any, excludePeerID string) {
	raw, err := encodeEnvelope(eventType, payload)
	if err != nil {
		return
	}
	normRoom := NormalizeRoom(room)
	h.mu.RLock()
	roomMap := h.rooms[normRoom]
	targets := make([]*Client, 0, len(roomMap))
	for id, c := range roomMap {
		if id == excludePeerID {
			continue
		}
		targets = append(targets, c)
	}
	h.mu.RUnlock()

	for _, c := range targets {
		c.enqueue(raw)
	}
}

// BroadcastAll sends an event to every connected peer across all rooms.
func (h *Hub) BroadcastAll(eventType string, payload any) {
	raw, err := encodeEnvelope(eventType, payload)
	if err != nil {
		return
	}
	h.mu.RLock()
	targets := make([]*Client, 0, len(h.peers))
	for _, c := range h.peers {
		targets = append(targets, c)
	}
	h.mu.RUnlock()

	for _, c := range targets {
		c.enqueue(raw)
	}
}

// CloseAll disconnects every active WebSocket client (used during graceful shutdown).
func (h *Hub) CloseAll() {
	h.mu.RLock()
	clients := make([]*Client, 0, len(h.peers))
	for _, c := range h.peers {
		clients = append(clients, c)
	}
	h.mu.RUnlock()

	for _, c := range clients {
		c.closeDone()
		_ = c.conn.Close()
	}
}

func (h *Hub) sendRaw(client *Client, eventType string, payload any) {
	raw, err := encodeEnvelope(eventType, payload)
	if err != nil {
		return
	}
	client.enqueue(raw)
}

func encodeEnvelope(eventType string, payload any) ([]byte, error) {
	return json.Marshal(Envelope{
		Type:    eventType,
		Payload: payload,
	})
}
