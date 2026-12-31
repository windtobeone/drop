import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  PeerInfo,
  PipeClosedEvent,
  PipeCompletedEvent,
  PipeOfferEvent,
  PipeProgressEvent,
  PipeReadyEvent,
  PipeRejectedEvent,
  ServerConfigInfo,
  StorageUsage,
  TempItem,
  TransferMode,
  WelcomePayload,
} from './types/api';
import {
  ApiError,
  MOBILE_PIPE_MAX_BYTES,
  cancelPipeSession,
  createPipeOffer,
  createTextSnippet,
  deleteTempItem,
  fetchServerInfo,
  lookupByCode,
  rejectPipeOffer,
  streamPipeChunks,
  streamPipeDownload,
  streamPipeUpload,
  triggerBlobSave,
  triggerNativeDownload,
  uploadTempFile,
  type PipeUploadHandle,
} from './lib/api';
import { buildBatchZipFileName, buildZipBlob, type ZipInputEntry } from './lib/zip';
import { DropWSClient, type WSState } from './lib/ws';
import { copyTextSafe } from './lib/clipboard';
import { detectLocalDeviceType } from './lib/format';
import { HeaderBar } from './components/HeaderBar';
import { PeerRadar } from './components/PeerRadar';
import { DropComposer } from './components/DropComposer';
import { RoomFeed } from './components/RoomFeed';
import {
  TransferModal,
  type ActivePipeTask,
  type BatchZipResult,
  type TempUploadTask,
} from './components/TransferModal';
import { QrModal } from './components/QrModal';
import { ToastStack, type ActiveToast, type ToastVariant } from './components/ToastStack';
import { HigTooltip } from './components/HigTooltip';

const LS_NAME_KEY = 'drop.displayName';
const LS_THEME_KEY = 'drop.theme';
const LS_MODE_KEY = 'drop.transferMode';
const LS_VISIBILITY_KEY = 'drop.composerVisibility';
const LS_DELETE_TOKENS_KEY = 'drop.deleteTokens';
const SS_PEER_ID_KEY = 'drop.tabPeerId';

function loadDeleteTokens(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(LS_DELETE_TOKENS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // ignore corrupted storage
  }
  return {};
}

function saveDeleteTokens(map: Record<string, string>): void {
  try {
    window.localStorage.setItem(LS_DELETE_TOKENS_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        await worker(items[idx]);
      }
    })
  );
}

function getInitialRoom(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get('room') || '').trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
  return raw.length >= 2 ? raw.slice(0, 32) : 'lobby';
}

function getInitialDark(): boolean {
  const saved = window.localStorage.getItem(LS_THEME_KEY);
  if (saved === 'dark') return true;
  if (saved === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

function buildLanBaseUrls(info: ServerConfigInfo | null): string[] {
  const out: string[] = [];
  const add = (u: string) => {
    const clean = u.replace(/\/+$/, '');
    if (clean && !out.includes(clean)) out.push(clean);
  };

  if (info?.publicUrl) add(info.publicUrl);
  const origin = window.location.origin;
  const isLoopbackOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin);

  if (!isLoopbackOrigin) {
    add(origin);
  }
  for (const u of info?.lanUrls || []) {
    add(u);
  }
  if (isLoopbackOrigin) {
    add(origin);
  }
  return out;
}

function summarizePeerTargets(targets: PeerInfo[]): string {
  if (targets.length === 0) return '';
  if (targets.length === 1) return targets[0].displayName;
  return `${targets[0].displayName} 等 ${targets.length} 台设备`;
}

export default function App() {
  const [info, setInfo] = useState<ServerConfigInfo | null>(null);
  const [room, setRoom] = useState<string>(getInitialRoom);
  const [dark, setDark] = useState<boolean>(getInitialDark);
  const [wsState, setWsState] = useState<WSState>('connecting');
  const [self, setSelf] = useState<PeerInfo | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [selectedPeerIds, setSelectedPeerIds] = useState<string[]>([]);
  const [items, setItems] = useState<TempItem[]>([]);
  const [storage, setStorage] = useState<StorageUsage>({
    used: 0,
    max: 10 * 1024 * 1024 * 1024,
  });

  const [transferMode, setTransferMode] = useState<TransferMode>(() => {
    const saved = window.localStorage.getItem(LS_MODE_KEY);
    return saved === 'temp' ? 'temp' : 'pipe';
  });
  const [ttlSeconds, setTtlSeconds] = useState<number>(1800);
  const [maxDownloads, setMaxDownloads] = useState<number>(0);
  const [composerVisibility, setComposerVisibility] = useState<'public' | 'code'>(() => {
    const saved = window.localStorage.getItem(LS_VISIBILITY_KEY);
    return saved === 'code' ? 'code' : 'public';
  });
  const [ownedDeleteTokens, setOwnedDeleteTokens] = useState<Record<string, string>>(loadDeleteTokens);

  const [incomingOffers, setIncomingOffers] = useState<ActivePipeTask[]>([]);
  const [outgoingPipes, setOutgoingPipes] = useState<ActivePipeTask[]>([]);
  const [uploadTasks, setUploadTasks] = useState<TempUploadTask[]>([]);
  const [batchMode, setBatchMode] = useState<'zip' | 'sequential' | null>(null);
  const [batchZip, setBatchZip] = useState<BatchZipResult | null>(null);
  const [textTargetPeers, setTextTargetPeers] = useState<PeerInfo[]>([]);
  const [pickupItem, setPickupItem] = useState<TempItem | null>(null);
  const [createdPrivateItem, setCreatedPrivateItem] = useState<TempItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TempItem | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);

  const [qrState, setQrState] = useState<{
    open: boolean;
    title: string;
    subtitle: string;
    urls: string[];
    badge?: string;
  }>({ open: false, title: '', subtitle: '', urls: [] });

  // Strict single-slot HIG Toast state
  const [activeToast, setActiveToast] = useState<ActiveToast | null>(null);

  const wsRef = useRef<DropWSClient | null>(null);
  const selfRef = useRef<PeerInfo | null>(null);
  const peersRef = useRef<PeerInfo[]>([]);
  const pendingPipeFilesRef = useRef<Map<string, File>>(new Map());
  const activePipeUploadRef = useRef<Map<string, PipeUploadHandle>>(new Map());
  const activePipeDownloadRef = useRef<Map<string, { abort: () => void }>>(new Map());
  const savedBlobUrlsRef = useRef<Map<string, string>>(new Map());
  const batchZipUrlRef = useRef<string | null>(null);
  const batchCancelledRef = useRef<boolean>(false);
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  selfRef.current = self;
  peersRef.current = peers;

  const revokeSavedBlob = useCallback((pipeId: string) => {
    const url = savedBlobUrlsRef.current.get(pipeId);
    if (url) {
      URL.revokeObjectURL(url);
      savedBlobUrlsRef.current.delete(pipeId);
    }
  }, []);

  const clearBatchZip = useCallback(() => {
    if (batchZipUrlRef.current) {
      URL.revokeObjectURL(batchZipUrlRef.current);
      batchZipUrlRef.current = null;
    }
    setBatchZip(null);
  }, []);

  const notify = useCallback((message: string, variant: ToastVariant = 'info') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    toastSeqRef.current += 1;
    setActiveToast({ seq: toastSeqRef.current, message, variant });
    toastTimerRef.current = window.setTimeout(() => {
      setActiveToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    const downloads = activePipeDownloadRef.current;
    const blobs = savedBlobUrlsRef.current;
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      downloads.forEach((h) => h.abort());
      downloads.clear();
      blobs.forEach((url) => URL.revokeObjectURL(url));
      blobs.clear();
      if (batchZipUrlRef.current) {
        URL.revokeObjectURL(batchZipUrlRef.current);
        batchZipUrlRef.current = null;
      }
    };
  }, []);

  // Sync HIG data-theme attribute & Tailwind dark class (self-evident UI change -> no Toast)
  useEffect(() => {
    const themeValue = dark ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', themeValue);
    document.documentElement.classList.toggle('dark', dark);
    window.localStorage.setItem(LS_THEME_KEY, themeValue);
  }, [dark]);

  const rememberDeleteToken = useCallback((itemId: string, token?: string) => {
    if (!token) return;
    setOwnedDeleteTokens((prev) => {
      const next = { ...prev, [itemId]: token };
      saveDeleteTokens(next);
      return next;
    });
  }, []);

  const forgetDeleteToken = useCallback((itemId: string) => {
    setOwnedDeleteTokens((prev) => {
      if (!(itemId in prev)) return prev;
      const next = { ...prev };
      delete next[itemId];
      saveDeleteTokens(next);
      return next;
    });
  }, []);

  const handleChangeVisibility = useCallback((v: 'public' | 'code') => {
    setComposerVisibility(v);
    window.localStorage.setItem(LS_VISIBILITY_KEY, v);
  }, []);

  const handleChangeMode = useCallback((mode: TransferMode) => {
    setTransferMode(mode);
    window.localStorage.setItem(LS_MODE_KEY, mode);
  }, []);

  useEffect(() => {
    fetchServerInfo()
      .then((cfg) => {
        setInfo(cfg);
        setStorage({ used: cfg.usedStorage, max: cfg.maxStorage });
        setTtlSeconds(cfg.defaultTtlSeconds || 1800);
      })
      .catch(() => {
        notify('无法获取服务配置，请检查局域网连接后刷新重试', 'destructive');
      });
  }, [notify]);

  const handleChangeRoom = useCallback((nextRoom: string) => {
    const normalized = nextRoom.trim().toLowerCase() || 'lobby';
    setRoom(normalized);
    setSelectedPeerIds([]);
    const url = new URL(window.location.href);
    if (normalized === 'lobby') {
      url.searchParams.delete('room');
    } else {
      url.searchParams.set('room', normalized);
    }
    window.history.replaceState({}, '', url.toString());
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

  const startPipePush = useCallback((pipeId: string, uploadUrl: string) => {
    const file = pendingPipeFilesRef.current.get(pipeId);
    if (!file) return;

    const startedAt = performance.now();
    setOutgoingPipes((prev) =>
      prev.map((task) => (task.id === pipeId ? { ...task, status: 'streaming' } : task))
    );

    const handle = streamPipeUpload(uploadUrl, file, (loaded, total) => {
      const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
      const speedBps = loaded / elapsedSec;
      setOutgoingPipes((prev) =>
        prev.map((task) =>
          task.id === pipeId
            ? {
                ...task,
                status: 'streaming',
                bytesTransferred: loaded,
                totalBytes: total || file.size,
                speedBps,
              }
            : task
        )
      );
    });

    activePipeUploadRef.current.set(pipeId, handle);
    handle.promise
      .then((res) => {
        pendingPipeFilesRef.current.delete(pipeId);
        activePipeUploadRef.current.delete(pipeId);
        setOutgoingPipes((prev) =>
          prev.map((task) =>
            task.id === pipeId
              ? {
                  ...task,
                  status: 'completed',
                  bytesTransferred: res.bytesTransferred,
                }
              : task
          )
        );
      })
      .catch((err: Error) => {
        pendingPipeFilesRef.current.delete(pipeId);
        activePipeUploadRef.current.delete(pipeId);
        setOutgoingPipes((prev) =>
          prev.map((task) => {
            if (task.id !== pipeId) return task;
            if (
              task.status === 'completed' ||
              task.status === 'rejected' ||
              task.status === 'cancelled'
            ) {
              return task;
            }
            return {
              ...task,
              status: 'failed',
              reason: err.message,
            };
          })
        );
      });
  }, []);

  useEffect(() => {
    const savedName = window.localStorage.getItem(LS_NAME_KEY) || '';
    const savedPeerId = window.sessionStorage.getItem(SS_PEER_ID_KEY) || undefined;
    const deviceType = detectLocalDeviceType();

    const client = new DropWSClient({
      room,
      name: savedName,
      deviceType,
      peerId: savedPeerId,
      onStateChange: setWsState,
      onEvent: (type, rawPayload) => {
        switch (type) {
          case 'welcome': {
            const p = rawPayload as WelcomePayload;
            window.sessionStorage.setItem(SS_PEER_ID_KEY, p.self.id);
            client.setPeerId(p.self.id);
            selfRef.current = p.self;
            peersRef.current = p.peers || [];
            setSelf(p.self);
            setPeers(p.peers || []);
            setItems(p.items || []);
            setSelectedPeerIds([]);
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
            setItems((prev) =>
              prev.map((item) => {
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
              })
            );
            setPickupItem((prev) =>
              prev && prev.senderId === peer.id && prev.senderName !== peer.displayName
                ? { ...prev, senderName: peer.displayName }
                : prev
            );
            setCreatedPrivateItem((prev) =>
              prev && prev.senderId === peer.id && prev.senderName !== peer.displayName
                ? { ...prev, senderName: peer.displayName }
                : prev
            );
            setOutgoingPipes((prev) =>
              prev.map((task) =>
                task.offer.targetPeerId === peer.id && task.offer.targetPeerName !== peer.displayName
                  ? { ...task, offer: { ...task.offer, targetPeerName: peer.displayName } }
                  : task
              )
            );
            setIncomingOffers((prev) =>
              prev.map((task) =>
                task.offer.senderId === peer.id && task.offer.senderName !== peer.displayName
                  ? { ...task, offer: { ...task.offer, senderName: peer.displayName } }
                  : task
              )
            );
            break;
          }
          case 'item_added': {
            const item = rawPayload as TempItem;
            setItems((prev) => {
              if (prev.some((x) => x.id === item.id)) return prev;
              return [item, ...prev];
            });
            if (item.senderId !== selfRef.current?.id) {
              const isTargeted =
                Boolean(item.targetPeerId) || Boolean(item.targetPeerIds?.length);
              const prefix = isTargeted ? '收到定向发送的' : '房间收到新的';
              notify(
                `${prefix}${item.kind === 'text' ? '纯文本' : `文件“${item.name}”`}`,
                'info'
              );
            }
            break;
          }
          case 'item_updated': {
            const item = rawPayload as TempItem;
            setItems((prev) => prev.map((x) => (x.id === item.id ? item : x)));
            break;
          }
          case 'item_removed': {
            const { id, reason } = rawPayload as { id: string; reason: string };
            setItems((prev) => prev.filter((x) => x.id !== id));
            forgetDeleteToken(id);
            if (reason === 'burned') {
              notify('文件已达下载次数上限并自动销毁', 'info');
            } else if (reason === 'evicted') {
              notify('暂存配额已满，系统已自动清理最早的文件', 'info');
            }
            break;
          }
          case 'storage_updated': {
            const s = rawPayload as StorageUsage;
            setStorage(s);
            break;
          }
          case 'pipe_offer': {
            const ev = rawPayload as PipeOfferEvent;
            setIncomingOffers((prev) => {
              if (prev.some((x) => x.id === ev.pipe.id)) return prev;
              return [
                ...prev,
                {
                  id: ev.pipe.id,
                  direction: 'incoming',
                  offer: ev.pipe,
                  downloadUrl: ev.downloadUrl,
                  status: 'waiting_accept',
                  bytesTransferred: 0,
                  totalBytes: ev.pipe.fileSize,
                  speedBps: 0,
                },
              ];
            });
            break;
          }
          case 'pipe_ready': {
            const ev = rawPayload as PipeReadyEvent;
            startPipePush(ev.id, ev.uploadUrl);
            break;
          }
          case 'pipe_progress': {
            const ev = rawPayload as PipeProgressEvent;
            setIncomingOffers((prev) =>
              prev.map((task) =>
                task.id === ev.id
                  ? {
                      ...task,
                      status: 'streaming',
                      bytesTransferred: Math.max(task.bytesTransferred, ev.bytesTransferred),
                      totalBytes: ev.totalBytes || task.totalBytes,
                    }
                  : task
              )
            );
            setOutgoingPipes((prev) =>
              prev.map((task) =>
                task.id === ev.id
                  ? {
                      ...task,
                      status: 'streaming',
                      bytesTransferred: Math.max(task.bytesTransferred, ev.bytesTransferred),
                      totalBytes: ev.totalBytes || task.totalBytes,
                    }
                  : task
              )
            );
            break;
          }
          case 'pipe_completed': {
            const ev = rawPayload as PipeCompletedEvent;
            pendingPipeFilesRef.current.delete(ev.id);
            activePipeUploadRef.current.delete(ev.id);
            const hasInPageDownload = activePipeDownloadRef.current.has(ev.id);
            if (!hasInPageDownload) {
              setIncomingOffers((prev) =>
                prev.map((task) =>
                  task.id === ev.id
                    ? { ...task, status: 'completed', bytesTransferred: ev.bytesTransferred }
                    : task
                )
              );
            }
            setOutgoingPipes((prev) =>
              prev.map((task) =>
                task.id === ev.id
                  ? { ...task, status: 'completed', bytesTransferred: ev.bytesTransferred }
                  : task
              )
            );
            if (!hasInPageDownload) {
              notify('零落盘直通传输已完成', 'success');
            }
            break;
          }
          case 'pipe_rejected': {
            const ev = rawPayload as PipeRejectedEvent;
            pendingPipeFilesRef.current.delete(ev.id);
            setOutgoingPipes((prev) =>
              prev.map((task) =>
                task.id === ev.id ? { ...task, status: 'rejected', reason: ev.reason } : task
              )
            );
            notify(ev.reason || '对方拒绝了直通传输', 'info');
            break;
          }
          case 'pipe_closed': {
            const ev = rawPayload as PipeClosedEvent;
            const handle = activePipeUploadRef.current.get(ev.id);
            if (handle) {
              handle.abort();
              activePipeUploadRef.current.delete(ev.id);
            }
            const dlHandle = activePipeDownloadRef.current.get(ev.id);
            if (dlHandle) {
              dlHandle.abort();
              activePipeDownloadRef.current.delete(ev.id);
            }
            pendingPipeFilesRef.current.delete(ev.id);
            setIncomingOffers((prev) =>
              prev.map((task) =>
                task.id === ev.id ? { ...task, status: ev.status, reason: ev.reason } : task
              )
            );
            setOutgoingPipes((prev) =>
              prev.map((task) =>
                task.id === ev.id ? { ...task, status: ev.status, reason: ev.reason } : task
              )
            );
            break;
          }
        }
      },
    });

    wsRef.current = client;
    return () => {
      client.close();
      wsRef.current = null;
    };
  }, [room, notify, startPipePush, forgetDeleteToken]);

  const handleRenameSelf = useCallback(
    (name: string) => {
      window.localStorage.setItem(LS_NAME_KEY, name);
      wsRef.current?.rename(name);
      notify(`设备昵称已更新为“${name}”`, 'success');
    },
    [notify]
  );

  // Uploads 1 single file copy on the server even when targeting multiple selected peers
  const enqueueTempUploads = useCallback(
    (
      files: File[],
      targetPeers: PeerInfo[] = [],
      overrides?: {
        maxDownloads?: number;
        successNote?: string;
        visibility?: 'public' | 'code';
        customCode?: string;
      }
    ) => {
      const currentSelf = selfRef.current;
      const targetIds = targetPeers.map((p) => p.id);
      const targetLabel = summarizePeerTargets(targetPeers);
      const effectiveMaxDownloads =
        overrides?.maxDownloads !== undefined ? overrides.maxDownloads : maxDownloads;
      const effectiveVisibility = targetIds.length > 0 ? undefined : overrides?.visibility;
      const showReceipt = effectiveVisibility === 'code' && files.length === 1;

      files.forEach((file, idx) => {
        if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
          notify(`无法上传“${file.name}”：超过单文件大小上限`, 'destructive');
          return;
        }
        const taskId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const startedAt = performance.now();

        const handle = uploadTempFile({
          file,
          room,
          senderId: currentSelf?.id || '',
          senderName: currentSelf?.displayName || '',
          visibility: effectiveVisibility,
          customCode: idx === 0 && files.length === 1 ? overrides?.customCode : undefined,
          targetPeerIds: targetIds.length > 0 ? targetIds : undefined,
          ttlSeconds,
          maxDownloads: effectiveMaxDownloads,
          onProgress: (loaded, total) => {
            const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
            const speedBps = loaded / elapsedSec;
            setUploadTasks((prev) =>
              prev.map((t) =>
                t.id === taskId ? { ...t, loaded, total: total || file.size, speedBps } : t
              )
            );
          },
        });

        setUploadTasks((prev) => [
          ...prev,
          {
            id: taskId,
            fileName: file.name,
            targetName:
              targetLabel || (effectiveVisibility === 'code' ? '私密取件柜' : undefined),
            loaded: 0,
            total: file.size,
            speedBps: 0,
            abort: handle.abort,
          },
        ]);

        handle.promise
          .then((item) => {
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            rememberDeleteToken(item.id, item.deleteToken);
            const cleanItem: TempItem = { ...item, deleteToken: undefined };
            setItems((prev) =>
              prev.some((x) => x.id === cleanItem.id) ? prev : [cleanItem, ...prev]
            );
            if (showReceipt) {
              setCreatedPrivateItem(cleanItem);
            }
            notify(
              overrides?.successNote
                ? overrides.successNote
                : targetLabel
                  ? `已精准发送“${item.name}”给 ${targetLabel}`
                  : effectiveVisibility === 'code'
                    ? `已存入私密取件柜（取件码 #${item.code}）`
                    : `已公开投放“${item.name}”（取件码 #${item.code}）`,
              'success'
            );
          })
          .catch((err: Error) => {
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            notify(err.message, 'destructive');
          });
      });
    },
    [info, room, ttlSeconds, maxDownloads, notify, rememberDeleteToken]
  );

  // Single or multi-peer, single or multi-file send from PeerRadar:
  // - Temp mode: single copy per file, strictly visible only to selected targets + sender
  // - Pipe mode: multi-file zero-disk pipe batch; >200 MiB files to mobile/tablet auto-route
  //   to targeted burn-after-download temp storage (maxDownloads = selected mobile count)
  const handleSendFilesToPeers = useCallback(
    async (targetPeers: PeerInfo[], files: File[]) => {
      if (targetPeers.length === 0 || files.length === 0) return;

      // Mobile browsers may briefly pause WS while the native Gallery/File Picker is open;
      // wait for foreground reconnect before sending and refresh target peer references.
      if (wsRef.current && !wsRef.current.isReady()) {
        const ready = await wsRef.current.waitForReady(4000);
        if (!ready) {
          notify('正在重连局域网房间，请稍后再试', 'destructive');
          return;
        }
      }

      const currentSelf = selfRef.current;
      if (!currentSelf) {
        notify('尚未连接到局域网房间，请稍后重试', 'destructive');
        return;
      }

      const latestPeers = peersRef.current;
      const resolvedTargets = targetPeers.map((orig) => {
        const exact = latestPeers.find((p) => p.id === orig.id);
        if (exact) return exact;
        const byName = latestPeers.filter(
          (p) => p.displayName === orig.displayName && p.id !== currentSelf.id
        );
        return byName.length === 1 ? byName[0] : orig;
      });

      if (transferMode === 'temp') {
        enqueueTempUploads(files, resolvedTargets);
        setSelectedPeerIds([]);
        return;
      }

      const validFiles: File[] = [];
      for (const file of files) {
        if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
          notify(`无法发送“${file.name}”：超过单文件大小上限`, 'destructive');
          continue;
        }
        validFiles.push(file);
      }
      if (validFiles.length === 0) return;

      interface DirectPipePlan {
        file: File;
        peer: PeerInfo;
      }
      const directPlans: DirectPipePlan[] = [];
      let mobileLargeFallbackCount = 0;

      for (const file of validFiles) {
        const mobileLargeTargets = resolvedTargets.filter(
          (p) =>
            (p.deviceType === 'mobile' || p.deviceType === 'tablet') &&
            file.size > MOBILE_PIPE_MAX_BYTES
        );
        const directTargets = resolvedTargets.filter(
          (p) =>
            !(
              (p.deviceType === 'mobile' || p.deviceType === 'tablet') &&
              file.size > MOBILE_PIPE_MAX_BYTES
            )
        );

        if (mobileLargeTargets.length > 0) {
          mobileLargeFallbackCount += 1;
          enqueueTempUploads([file], mobileLargeTargets, {
            maxDownloads: mobileLargeTargets.length,
            successNote: `大文件“${file.name}”已按阅后即焚定向投放，移动设备下载后自动删盘`,
          });
        }
        for (const peer of directTargets) {
          directPlans.push({ file, peer });
        }
      }

      if (mobileLargeFallbackCount > 0 && directPlans.length === 0) {
        setSelectedPeerIds([]);
        notify('大文件（>200MB）发往移动设备已自动转为阅后即焚断点直传（下载后立即删盘）', 'info');
        return;
      }

      const dispatchPlans = async (sender: PeerInfo) => {
        const results = await Promise.allSettled(
          directPlans.map(({ file, peer }) =>
            createPipeOffer({
              room,
              senderId: sender.id,
              senderName: sender.displayName,
              targetPeerId: peer.id,
              fileName: file.name,
              fileSize: file.size,
              mimeType: file.type || 'application/octet-stream',
            }).then((res) => ({ res, file }))
          )
        );

        const created: ActivePipeTask[] = [];
        const errors: Error[] = [];
        for (const r of results) {
          if (r.status === 'fulfilled') {
            const { pipe } = r.value.res;
            const file = r.value.file;
            pendingPipeFilesRef.current.set(pipe.id, file);
            created.push({
              id: pipe.id,
              direction: 'outgoing',
              offer: pipe,
              status: 'waiting_accept',
              bytesTransferred: 0,
              totalBytes: file.size,
              speedBps: 0,
            });
          } else {
            errors.push(r.reason instanceof Error ? r.reason : new Error('请求失败'));
          }
        }
        return { created, errors };
      };

      let { created: createdTasks, errors: failedErrors } = await dispatchPlans(currentSelf);

      // If mobile OS silently killed the TCP socket while the file picker was open,
      // server returns SENDER_OFFLINE even though ws.readyState looked OPEN locally.
      // Force a fresh handshake and retry once transparently.
      if (
        createdTasks.length === 0 &&
        failedErrors.length > 0 &&
        failedErrors.every((err) => err instanceof ApiError && err.code === 'SENDER_OFFLINE') &&
        wsRef.current
      ) {
        wsRef.current.forceReconnect();
        const reconnected = await wsRef.current.waitForReady(3500);
        if (reconnected && selfRef.current) {
          const retry = await dispatchPlans(selfRef.current);
          createdTasks = retry.created;
          failedErrors = retry.errors;
        }
      }

      if (createdTasks.length > 0) {
        setOutgoingPipes((prev) => [...createdTasks, ...prev]);
        setSelectedPeerIds([]);
        if (mobileLargeFallbackCount > 0) {
          notify('已发起零落盘直通；发往移动设备的大文件已自动转为阅后即焚断点直传', 'info');
        } else if (createdTasks.length > 1) {
          notify(
            failedErrors.length > 0
              ? `已发起 ${createdTasks.length} 项直通邀请（${failedErrors.length} 项失败）`
              : `已发起 ${createdTasks.length} 项直通邀请`,
            'info'
          );
        }
      } else if (failedErrors.length > 0) {
        const reason = failedErrors[0].message || '所选设备当前均不在线';
        notify(`无法发起直通传输：${reason}`, 'destructive');
      }
    },
    [transferMode, enqueueTempUploads, info, room, notify]
  );

  const handleSendText = useCallback(
    async (
      content: string,
      targetPeers: PeerInfo[] = [],
      opts?: { visibility?: 'public' | 'code'; customCode?: string }
    ) => {
      const currentSelf = selfRef.current;
      const targetIds = targetPeers.map((p) => p.id);
      const targetLabel = summarizePeerTargets(targetPeers);
      const effectiveVisibility = targetIds.length > 0 ? undefined : opts?.visibility;
      try {
        const item = await createTextSnippet({
          room,
          senderId: currentSelf?.id || '',
          senderName: currentSelf?.displayName || '',
          visibility: effectiveVisibility,
          code: targetIds.length === 0 ? opts?.customCode : undefined,
          targetPeerIds: targetIds.length > 0 ? targetIds : undefined,
          content,
          ttlSeconds,
        });
        rememberDeleteToken(item.id, item.deleteToken);
        const cleanItem: TempItem = { ...item, deleteToken: undefined };
        setItems((prev) =>
          prev.some((x) => x.id === cleanItem.id) ? prev : [cleanItem, ...prev]
        );
        if (targetIds.length > 0) {
          setSelectedPeerIds([]);
        }
        if (effectiveVisibility === 'code') {
          setCreatedPrivateItem(cleanItem);
        }
        notify(
          targetLabel
            ? `已精准发送纯文本给 ${targetLabel}`
            : effectiveVisibility === 'code'
              ? `私密文本已寄存（取件码 #${item.code}）`
              : '纯文本已公开发送到房间暂存栏',
          'success'
        );
      } catch (err) {
        notify((err as Error).message, 'destructive');
        throw err;
      }
    },
    [room, ttlSeconds, notify, rememberDeleteToken]
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;

      const pastedFiles = Array.from(cd.files || []);
      if (pastedFiles.length > 0) {
        e.preventDefault();
        enqueueTempUploads(pastedFiles, [], { visibility: composerVisibility });
        return;
      }

      const text = cd.getData('text/plain');
      if (text && text.trim()) {
        e.preventDefault();
        void handleSendText(text, [], { visibility: composerVisibility }).catch(() => {});
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [enqueueTempUploads, handleSendText, composerVisibility]);

  const canDeleteItem = useCallback(
    (item: TempItem) =>
      Boolean(ownedDeleteTokens[item.id] || (self?.id && item.senderId === self.id)),
    [ownedDeleteTokens, self?.id]
  );

  const handleConfirmDelete = useCallback(
    async (item: TempItem) => {
      setDeletingItem(true);
      try {
        await deleteTempItem(item.id, room, ownedDeleteTokens[item.id], selfRef.current?.id);
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        forgetDeleteToken(item.id);
        setDeleteTarget(null);
        notify('暂存条目已销毁', 'success');
      } catch (err) {
        notify((err as Error).message, 'destructive');
      } finally {
        setDeletingItem(false);
      }
    },
    [room, ownedDeleteTokens, forgetDeleteToken, notify]
  );

  const handleLookupCode = useCallback(
    async (code: string) => {
      try {
        const found = await lookupByCode(code);
        setPickupItem(found);
      } catch (err) {
        notify((err as Error).message, 'destructive');
      }
    },
    [notify]
  );

  const handleAcceptPipe = useCallback(
    (task: ActivePipeTask) => {
      if (!task.downloadUrl) return;
      setIncomingOffers((prev) =>
        prev.map((x) =>
          x.id === task.id ? { ...x, status: 'waiting_upload', bytesTransferred: 0, speedBps: 0 } : x
        )
      );

      const localDevice = selfRef.current?.deviceType || detectLocalDeviceType();
      const useInPageStream =
        localDevice !== 'desktop' || task.offer.fileSize <= MOBILE_PIPE_MAX_BYTES;

      if (!useInPageStream) {
        triggerNativeDownload(task.downloadUrl, task.offer.fileName);
        return;
      }

      let streamStartedAt = 0;
      const handle = streamPipeDownload(
        task.downloadUrl,
        task.offer.fileName,
        task.offer.mimeType,
        task.offer.fileSize,
        (loaded, total) => {
          if (streamStartedAt === 0 && loaded > 0) {
            streamStartedAt = performance.now();
          }
          const elapsedSec =
            streamStartedAt > 0 ? Math.max(0.1, (performance.now() - streamStartedAt) / 1000) : 0.1;
          const speedBps = loaded / elapsedSec;
          setIncomingOffers((prev) =>
            prev.map((x) =>
              x.id === task.id
                ? {
                    ...x,
                    status: 'streaming',
                    bytesTransferred: Math.max(x.bytesTransferred, loaded),
                    totalBytes: total || x.totalBytes,
                    speedBps,
                  }
                : x
            )
          );
        }
      );

      activePipeDownloadRef.current.set(task.id, handle);
      handle.promise
        .then(({ blobUrl, bytesTransferred }) => {
          activePipeDownloadRef.current.delete(task.id);
          savedBlobUrlsRef.current.set(task.id, blobUrl);
          setIncomingOffers((prev) =>
            prev.map((x) =>
              x.id === task.id
                ? {
                    ...x,
                    status: 'completed',
                    bytesTransferred,
                    savedBlobUrl: blobUrl,
                  }
                : x
            )
          );
          notify('零落盘直通接收完成，已触发保存', 'success');
        })
        .catch((err: Error) => {
          activePipeDownloadRef.current.delete(task.id);
          setIncomingOffers((prev) =>
            prev.map((x) => {
              if (x.id !== task.id) return x;
              if (x.status === 'completed' || x.status === 'cancelled') return x;
              return { ...x, status: 'failed', reason: err.message };
            })
          );
        });
    },
    [notify]
  );

  const handleRejectPipe = useCallback(
    async (task: ActivePipeTask) => {
      setIncomingOffers((prev) => prev.filter((x) => x.id !== task.id));
      try {
        await rejectPipeOffer(task.id, selfRef.current?.id || '');
      } catch (err) {
        notify((err as Error).message, 'destructive');
      }
    },
    [notify]
  );

  const handleCancelPipe = useCallback(
    async (task: ActivePipeTask) => {
      const handle = activePipeUploadRef.current.get(task.id);
      if (handle) {
        handle.abort();
        activePipeUploadRef.current.delete(task.id);
      }
      const dlHandle = activePipeDownloadRef.current.get(task.id);
      if (dlHandle) {
        dlHandle.abort();
        activePipeDownloadRef.current.delete(task.id);
      }
      revokeSavedBlob(task.id);
      pendingPipeFilesRef.current.delete(task.id);
      try {
        await cancelPipeSession(task.id, selfRef.current?.id || '');
      } catch {
        // ignore already closed
      }
      if (task.direction === 'incoming') {
        setIncomingOffers((prev) => prev.filter((x) => x.id !== task.id));
      } else {
        setOutgoingPipes((prev) => prev.filter((x) => x.id !== task.id));
      }
      notify('已取消直通传输', 'info');
    },
    [notify, revokeSavedBlob]
  );

  // Scheme A batch multi-file accept: 1-click ZIP Store packaging or sequential original files
  const handleAcceptBatch = useCallback(
    async (
      selectedTasks: ActivePipeTask[],
      rejectedTasks: ActivePipeTask[],
      mode: 'zip' | 'sequential'
    ) => {
      if (selectedTasks.length === 0) return;

      batchCancelledRef.current = false;
      clearBatchZip();
      setBatchMode(mode);

      const selfId = selfRef.current?.id || '';
      const rejectedIdSet = new Set(rejectedTasks.map((t) => t.id));
      const selectedIdSet = new Set(selectedTasks.map((t) => t.id));

      // Immediately reject unchecked files so sender stops waiting for them
      if (rejectedTasks.length > 0) {
        setIncomingOffers((prev) => prev.filter((x) => !rejectedIdSet.has(x.id)));
        void Promise.allSettled(rejectedTasks.map((t) => rejectPipeOffer(t.id, selfId)));
      }

      setIncomingOffers((prev) =>
        prev.map((x) =>
          selectedIdSet.has(x.id)
            ? { ...x, status: 'waiting_upload', bytesTransferred: 0, speedBps: 0 }
            : x
        )
      );

      if (mode === 'zip') {
        const zipEntries: ZipInputEntry[] = [];
        let totalPackedBytes = 0;

        await runWithConcurrency(selectedTasks, 3, async (task) => {
          if (batchCancelledRef.current || !task.downloadUrl) return;
          let streamStartedAt = 0;

          const handle = streamPipeChunks(
            task.downloadUrl,
            task.offer.fileSize,
            (loaded, total) => {
              if (streamStartedAt === 0 && loaded > 0) {
                streamStartedAt = performance.now();
              }
              const elapsedSec =
                streamStartedAt > 0
                  ? Math.max(0.1, (performance.now() - streamStartedAt) / 1000)
                  : 0.1;
              const speedBps = loaded / elapsedSec;
              setIncomingOffers((prev) =>
                prev.map((x) =>
                  x.id === task.id
                    ? {
                        ...x,
                        status: 'streaming',
                        bytesTransferred: Math.max(x.bytesTransferred, loaded),
                        totalBytes: total || x.totalBytes,
                        speedBps,
                      }
                    : x
                )
              );
            }
          );

          activePipeDownloadRef.current.set(task.id, handle);
          try {
            const res = await handle.promise;
            activePipeDownloadRef.current.delete(task.id);
            zipEntries.push({
              name: task.offer.fileName,
              chunks: res.chunks,
              size: res.bytesTransferred,
            });
            totalPackedBytes += res.bytesTransferred;
            setIncomingOffers((prev) =>
              prev.map((x) =>
                x.id === task.id
                  ? { ...x, status: 'completed', bytesTransferred: res.bytesTransferred, speedBps: 0 }
                  : x
              )
            );
          } catch (err) {
            activePipeDownloadRef.current.delete(task.id);
            const msg = err instanceof Error ? err.message : '直通接收失败';
            setIncomingOffers((prev) =>
              prev.map((x) => {
                if (x.id !== task.id) return x;
                if (x.status === 'completed' || x.status === 'cancelled') return x;
                return { ...x, status: 'failed', reason: msg, speedBps: 0 };
              })
            );
          }
        });

        if (!batchCancelledRef.current && zipEntries.length > 0) {
          const packedCount = zipEntries.length;
          const zipBlob = buildZipBlob(zipEntries);
          zipEntries.length = 0; // release chunk references promptly
          const zipUrl = URL.createObjectURL(zipBlob);
          const zipFileName = buildBatchZipFileName(packedCount);
          batchZipUrlRef.current = zipUrl;
          setBatchZip({
            url: zipUrl,
            fileName: zipFileName,
            count: packedCount,
            totalBytes: totalPackedBytes,
          });
          triggerBlobSave(zipUrl, zipFileName);
          notify(`已将 ${packedCount} 个文件打包为 ZIP 并触发保存`, 'success');
        }
        return;
      }

      // Sequential original-file mode
      const localDevice = selfRef.current?.deviceType || detectLocalDeviceType();
      const concurrency = localDevice === 'desktop' ? 2 : 1;
      let succeededCount = 0;

      await runWithConcurrency(selectedTasks, concurrency, async (task) => {
        if (batchCancelledRef.current || !task.downloadUrl) return;
        const useInPageStream =
          localDevice !== 'desktop' || task.offer.fileSize <= MOBILE_PIPE_MAX_BYTES;

        if (!useInPageStream) {
          triggerNativeDownload(task.downloadUrl, task.offer.fileName);
          succeededCount += 1;
          await new Promise((r) => window.setTimeout(r, 300));
          return;
        }

        let streamStartedAt = 0;
        const handle = streamPipeDownload(
          task.downloadUrl,
          task.offer.fileName,
          task.offer.mimeType,
          task.offer.fileSize,
          (loaded, total) => {
            if (streamStartedAt === 0 && loaded > 0) {
              streamStartedAt = performance.now();
            }
            const elapsedSec =
              streamStartedAt > 0
                ? Math.max(0.1, (performance.now() - streamStartedAt) / 1000)
                : 0.1;
            const speedBps = loaded / elapsedSec;
            setIncomingOffers((prev) =>
              prev.map((x) =>
                x.id === task.id
                  ? {
                      ...x,
                      status: 'streaming',
                      bytesTransferred: Math.max(x.bytesTransferred, loaded),
                      totalBytes: total || x.totalBytes,
                      speedBps,
                    }
                  : x
              )
            );
          }
        );

        activePipeDownloadRef.current.set(task.id, handle);
        try {
          const { blobUrl, bytesTransferred } = await handle.promise;
          activePipeDownloadRef.current.delete(task.id);
          savedBlobUrlsRef.current.set(task.id, blobUrl);
          succeededCount += 1;
          setIncomingOffers((prev) =>
            prev.map((x) =>
              x.id === task.id
                ? {
                    ...x,
                    status: 'completed',
                    bytesTransferred,
                    savedBlobUrl: blobUrl,
                    speedBps: 0,
                  }
                : x
            )
          );
        } catch (err) {
          activePipeDownloadRef.current.delete(task.id);
          const msg = err instanceof Error ? err.message : '直通接收失败';
          setIncomingOffers((prev) =>
            prev.map((x) => {
              if (x.id !== task.id) return x;
              if (x.status === 'completed' || x.status === 'cancelled') return x;
              return { ...x, status: 'failed', reason: msg, speedBps: 0 };
            })
          );
        }
      });

      if (!batchCancelledRef.current && succeededCount > 0) {
        notify(`已完成 ${succeededCount} 个文件直通保存`, 'success');
      }
    },
    [clearBatchZip, notify]
  );

  const handleRejectBatch = useCallback(
    async (tasks: ActivePipeTask[]) => {
      const idSet = new Set(tasks.map((t) => t.id));
      const selfId = selfRef.current?.id || '';
      setIncomingOffers((prev) => prev.filter((x) => !idSet.has(x.id)));
      setBatchMode(null);
      clearBatchZip();
      await Promise.allSettled(
        tasks
          .filter((t) => t.status === 'waiting_accept')
          .map((t) => rejectPipeOffer(t.id, selfId))
      );
    },
    [clearBatchZip]
  );

  const handleCancelBatch = useCallback(
    async (tasks: ActivePipeTask[]) => {
      batchCancelledRef.current = true;
      const idSet = new Set(tasks.map((t) => t.id));
      const selfId = selfRef.current?.id || '';

      for (const t of tasks) {
        const dl = activePipeDownloadRef.current.get(t.id);
        if (dl) {
          dl.abort();
          activePipeDownloadRef.current.delete(t.id);
        }
        revokeSavedBlob(t.id);
      }
      clearBatchZip();
      setBatchMode(null);
      setIncomingOffers((prev) => prev.filter((x) => !idSet.has(x.id)));

      await Promise.allSettled(
        tasks
          .filter((t) => t.status !== 'completed' && t.status !== 'rejected')
          .map((t) => cancelPipeSession(t.id, selfId))
      );
      notify('已取消批量直通传输', 'info');
    },
    [clearBatchZip, notify, revokeSavedBlob]
  );

  const handleDismissBatch = useCallback(
    (taskIds: string[]) => {
      const idSet = new Set(taskIds);
      for (const id of taskIds) {
        revokeSavedBlob(id);
      }
      clearBatchZip();
      setBatchMode(null);
      setIncomingOffers((prev) => prev.filter((x) => !idSet.has(x.id)));
    },
    [clearBatchZip, revokeSavedBlob]
  );

  const lanBaseUrls = useMemo(() => buildLanBaseUrls(info), [info]);

  const openLanQr = useCallback(() => {
    const suffix = room === 'lobby' ? '' : `/?room=${encodeURIComponent(room)}`;
    const urls = lanBaseUrls.map((base) => `${base}${suffix}`);
    setQrState({
      open: true,
      title: room === 'lobby' ? '扫码加入局域网大厅' : `扫码加入房间 #${room}`,
      subtitle: '同一局域网下的手机扫码即可立即发现并互传文件',
      urls,
    });
  }, [lanBaseUrls, room]);

  const openItemQr = useCallback(
    (item: TempItem) => {
      const urls = lanBaseUrls.map(
        (base) => `${base}/api/codes/${encodeURIComponent(item.code)}/download`
      );
      setQrState({
        open: true,
        title: '扫码直接下载',
        subtitle: item.name,
        urls,
        badge: `取件码 ${item.code}`,
      });
    },
    [lanBaseUrls]
  );

  return (
    <div className="min-h-screen flex flex-col bg-bg-canvas text-text-primary drop-page-shell">
      <HeaderBar
        room={room}
        defaultRoom={info?.defaultRoom || 'lobby'}
        wsState={wsState}
        storage={storage}
        peerCount={peers.length}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        onChangeRoom={handleChangeRoom}
        onOpenLanQr={openLanQr}
        onNotify={notify}
      />

      <main className="hig-main mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <div className="lg:col-span-6 flex flex-col min-w-0">
            <PeerRadar
              self={self}
              peers={peers}
              selectedPeerIds={selectedPeerIds}
              transferMode={transferMode}
              onChangeMode={handleChangeMode}
              onToggleSelectPeer={handleToggleSelectPeer}
              onSetSelectedPeerIds={setSelectedPeerIds}
              onSelectAllPeers={handleSelectAllPeers}
              onClearSelection={handleClearSelection}
              onSendFilesToPeers={(targets, files) => void handleSendFilesToPeers(targets, files)}
              onOpenTextToPeers={setTextTargetPeers}
              onRenameSelf={handleRenameSelf}
              onOpenLanQr={openLanQr}
            />
          </div>

          <div className="lg:col-span-6 flex flex-col gap-5 min-w-0">
            <DropComposer
              maxFileSize={info?.maxFileSize ?? 5 * 1024 * 1024 * 1024}
              ttlSeconds={ttlSeconds}
              maxDownloads={maxDownloads}
              visibility={composerVisibility}
              onChangeTtl={setTtlSeconds}
              onChangeMaxDownloads={setMaxDownloads}
              onChangeVisibility={handleChangeVisibility}
              onUploadRoomFiles={(files, customCode) =>
                enqueueTempUploads(files, [], { visibility: composerVisibility, customCode })
              }
              onSendRoomText={(content, customCode) =>
                handleSendText(content, [], { visibility: composerVisibility, customCode })
              }
              onLookupCode={handleLookupCode}
            />

            <RoomFeed
              items={items}
              selfId={self?.id || ''}
              canDeleteItem={canDeleteItem}
              onRequestDelete={setDeleteTarget}
              onShowItemQr={openItemQr}
              onNotify={notify}
            />
          </div>
        </div>
      </main>

      <footer className="py-4 text-center hig-caption">
        Drop v{info?.version || '1.0.0'} · HTTP / HTTPS 全兼容 · 零落盘直通与自动清理暂存
      </footer>

      <TransferModal
        incomingOffers={incomingOffers}
        outgoingPipes={outgoingPipes}
        uploadTasks={uploadTasks}
        textTargetPeers={textTargetPeers}
        pickupItem={pickupItem}
        createdPrivateItem={createdPrivateItem}
        deleteTarget={deleteTarget}
        deletingItem={deletingItem}
        isMobileDevice={(self?.deviceType || detectLocalDeviceType()) !== 'desktop'}
        batchMode={batchMode}
        batchZip={batchZip}
        onAcceptPipe={handleAcceptPipe}
        onRejectPipe={(task) => void handleRejectPipe(task)}
        onCancelPipe={(task) => void handleCancelPipe(task)}
        onDismissIncoming={(pipeId) => {
          revokeSavedBlob(pipeId);
          setIncomingOffers((prev) => prev.filter((x) => x.id !== pipeId));
        }}
        onAcceptBatch={(selected, rejected, mode) =>
          void handleAcceptBatch(selected, rejected, mode)
        }
        onRejectBatch={(tasks) => void handleRejectBatch(tasks)}
        onCancelBatch={(tasks) => void handleCancelBatch(tasks)}
        onDismissBatch={handleDismissBatch}
        onDismissOutgoing={(pipeId) =>
          setOutgoingPipes((prev) => prev.filter((x) => x.id !== pipeId))
        }
        onCloseTextModal={() => setTextTargetPeers([])}
        onSubmitPeersText={(targets, content) => handleSendText(content, targets)}
        onClosePickup={() => setPickupItem(null)}
        onCloseCreatedPrivate={() => setCreatedPrivateItem(null)}
        onShowPrivateItemQr={openItemQr}
        onCopyText={(content) => {
          void copyTextSafe(content).then((ok) =>
            notify(
              ok ? '已复制文本内容' : '无法写入剪贴板，请手动复制',
              ok ? 'success' : 'destructive'
            )
          );
        }}
        onCopyCode={(code) => {
          void copyTextSafe(code).then((ok) =>
            notify(
              ok ? `已复制取件码 #${code}` : '无法写入剪贴板，请手动复制',
              ok ? 'success' : 'destructive'
            )
          );
        }}
        onCancelDelete={() => {
          if (!deletingItem) setDeleteTarget(null);
        }}
        onConfirmDelete={handleConfirmDelete}
      />

      <QrModal
        open={qrState.open}
        title={qrState.title}
        subtitle={qrState.subtitle}
        urls={qrState.urls}
        badge={qrState.badge}
        dark={dark}
        onClose={() => setQrState((prev) => ({ ...prev, open: false }))}
        onNotify={notify}
      />

      <ToastStack toast={activeToast} />
      <HigTooltip />
    </div>
  );
}
