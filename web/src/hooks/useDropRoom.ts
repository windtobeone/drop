import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { PeerInfo, StorageUsage, TempItem, WelcomePayload } from '../types/api';
import { setActivePeerToken } from '../lib/api';
import { DropWSClient, type WSState } from '../lib/ws';
import { detectLocalDeviceType } from '../lib/format';
import { safeGetLocal, safeGetSession, safeSetLocal, safeSetSession } from '../lib/storage';

const LS_NAME_KEY = 'drop.displayName';
const SS_PEER_ID_KEY = 'drop.tabPeerId';
const SS_PEER_TOKEN_KEY = 'drop.tabPeerToken';

export interface DropRoomEventHandlers {
  onWelcomeReconnect?: () => void;
  onPeerUpdated?: (peer: PeerInfo) => void;
  onItemRemoved?: (itemId: string) => void;
  onPipeEvent?: (type: string, payload: unknown) => void;
  onBeforeRoomChange?: () => void;
}

function getInitialRoom(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get('room') || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
  return raw.length >= 2 ? raw.slice(0, 32) : 'lobby';
}

function applyPeerRenameToItems(items: TempItem[], peer: PeerInfo): TempItem[] {
  return items.map((item) => {
    let changed = false;
    let nextSenderName = item.senderName;
    let nextTargetNames = item.targetPeerNames;

    if (item.senderId === peer.id && item.senderName !== peer.displayName) {
      nextSenderName = peer.displayName;
      changed = true;
    }

    if (
      item.targetPeerIds &&
      item.targetPeerNames &&
      item.targetPeerIds.length === item.targetPeerNames.length &&
      item.targetPeerIds.includes(peer.id)
    ) {
      const updatedNames = item.targetPeerNames.map((name, idx) =>
        item.targetPeerIds![idx] === peer.id ? peer.displayName : name
      );
      if (updatedNames.some((name, idx) => name !== item.targetPeerNames![idx])) {
        nextTargetNames = updatedNames;
        changed = true;
      }
    }

    return changed
      ? { ...item, senderName: nextSenderName, targetPeerNames: nextTargetNames }
      : item;
  });
}

export function useDropRoom(eventsRef: MutableRefObject<DropRoomEventHandlers>) {
  const [room, setRoom] = useState<string>(getInitialRoom);
  const [wsState, setWsState] = useState<WSState>('connecting');
  const [self, setSelf] = useState<PeerInfo | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [selectedPeerIds, setSelectedPeerIds] = useState<string[]>([]);
  const [items, setItems] = useState<TempItem[]>([]);
  const [storage, setStorage] = useState<StorageUsage>({
    used: 0,
    max: 10 * 1024 * 1024 * 1024,
  });

  const wsRef = useRef<DropWSClient | null>(null);
  const selfRef = useRef<PeerInfo | null>(null);
  const peersRef = useRef<PeerInfo[]>([]);
  const currentRoomRef = useRef<string>(room);

  selfRef.current = self;
  peersRef.current = peers;
  currentRoomRef.current = room;

  useEffect(() => {
    const savedName = safeGetLocal(LS_NAME_KEY) || '';
    const savedPeerId = safeGetSession(SS_PEER_ID_KEY) || undefined;
    const savedPeerToken = safeGetSession(SS_PEER_TOKEN_KEY) || undefined;
    const deviceType = detectLocalDeviceType();

    const handleEvent = (type: string, rawPayload: unknown) => {
      const hooks = eventsRef.current;
      switch (type) {
        case 'welcome': {
          const p = rawPayload as WelcomePayload;
          safeSetSession(SS_PEER_ID_KEY, p.self.id);
          if (p.peerToken) {
            safeSetSession(SS_PEER_TOKEN_KEY, p.peerToken);
            setActivePeerToken(p.peerToken);
          }
          client.setPeerIdentity(p.self.id, p.peerToken);
          selfRef.current = p.self;
          peersRef.current = p.peers || [];
          setSelf(p.self);
          setPeers(p.peers || []);
          setItems(p.items || []);
          setSelectedPeerIds([]);
          hooks.onWelcomeReconnect?.();
          if (p.storage) setStorage(p.storage);
          client.markWelcomeReceived();
          break;
        }
        case 'peer_joined': {
          const peer = rawPayload as PeerInfo;
          setPeers((prev) => (prev.some((x) => x.id === peer.id) ? prev : [...prev, peer]));
          break;
        }
        case 'peer_left': {
          const { id } = rawPayload as { id: string };
          setPeers((prev) => prev.filter((x) => x.id !== id));
          setSelectedPeerIds((prev) => prev.filter((pid) => pid !== id));
          break;
        }
        case 'peer_updated': {
          const peer = rawPayload as PeerInfo;
          setPeers((prev) => prev.map((x) => (x.id === peer.id ? peer : x)));
          if (selfRef.current?.id === peer.id) {
            setSelf(peer);
          }
          setItems((prev) => applyPeerRenameToItems(prev, peer));
          hooks.onPeerUpdated?.(peer);
          break;
        }
        case 'item_added': {
          const item = rawPayload as TempItem;
          setItems((prev) => (prev.some((x) => x.id === item.id) ? prev : [item, ...prev]));
          break;
        }
        case 'item_updated': {
          const item = rawPayload as TempItem;
          setItems((prev) => prev.map((x) => (x.id === item.id ? item : x)));
          break;
        }
        case 'item_removed': {
          const { id } = rawPayload as { id: string; reason: string };
          setItems((prev) => prev.filter((x) => x.id !== id));
          hooks.onItemRemoved?.(id);
          break;
        }
        case 'storage_updated': {
          setStorage(rawPayload as StorageUsage);
          break;
        }
        default: {
          if (type.startsWith('pipe_')) {
            hooks.onPipeEvent?.(type, rawPayload);
          }
          break;
        }
      }
    };

    const client = new DropWSClient({
      room,
      name: savedName,
      deviceType,
      peerId: savedPeerId,
      peerToken: savedPeerToken,
      onStateChange: setWsState,
      onEvent: handleEvent,
    });

    wsRef.current = client;
    return () => {
      client.close();
      wsRef.current = null;
    };
  }, [room, eventsRef]);

  const handleChangeRoom = useCallback(
    (nextRoom: string) => {
      const normalized = nextRoom.trim().toLowerCase() || 'lobby';
      if (normalized === currentRoomRef.current) return;

      eventsRef.current.onBeforeRoomChange?.();
      setSelectedPeerIds([]);

      currentRoomRef.current = normalized;
      setRoom(normalized);
      const url = new URL(window.location.href);
      if (normalized === 'lobby') {
        url.searchParams.delete('room');
      } else {
        url.searchParams.set('room', normalized);
      }
      window.history.replaceState({}, '', url.toString());
    },
    [eventsRef]
  );

  const handleRenameSelf = useCallback((name: string) => {
    safeSetLocal(LS_NAME_KEY, name);
    wsRef.current?.rename(name);
  }, []);

  const handleToggleSelectPeer = useCallback((peerId: string) => {
    setSelectedPeerIds((prev) =>
      prev.includes(peerId) ? prev.filter((id) => id !== peerId) : [...prev, peerId]
    );
  }, []);

  const handleSelectAllPeers = useCallback(() => {
    const selfId = selfRef.current?.id;
    setSelectedPeerIds(peers.filter((p) => p.id !== selfId).map((p) => p.id));
  }, [peers]);

  const handleClearSelection = useCallback(() => {
    setSelectedPeerIds([]);
  }, []);

  return {
    room,
    wsState,
    self,
    peers,
    selectedPeerIds,
    items,
    storage,
    wsRef,
    selfRef,
    peersRef,
    currentRoomRef,
    setItems,
    setStorage,
    setSelectedPeerIds,
    handleChangeRoom,
    handleRenameSelf,
    handleToggleSelectPeer,
    handleSelectAllPeers,
    handleClearSelection,
  };
}
