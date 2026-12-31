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
  cancelPipeSession,
  createPipeOffer,
  createTextSnippet,
  deleteTempItem,
  fetchServerInfo,
  lookupByCode,
  rejectPipeOffer,
  streamPipeUpload,
  triggerNativeDownload,
  uploadTempFile,
  type PipeUploadHandle,
} from './lib/api';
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
  type TempUploadTask,
} from './components/TransferModal';
import { QrModal } from './components/QrModal';
import { ToastStack, type ToastItem } from './components/ToastStack';

const LS_NAME_KEY = 'drop.displayName';
const LS_THEME_KEY = 'drop.theme';
const LS_MODE_KEY = 'drop.transferMode';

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

export default function App() {
  const [info, setInfo] = useState<ServerConfigInfo | null>(null);
  const [room, setRoom] = useState<string>(getInitialRoom);
  const [dark, setDark] = useState<boolean>(getInitialDark);
  const [wsState, setWsState] = useState<WSState>('connecting');
  const [self, setSelf] = useState<PeerInfo | null>(null);
  const [peers, setPeers] = useState<PeerInfo[]>([]);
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

  const [incomingOffer, setIncomingOffer] = useState<ActivePipeTask | null>(null);
  const [outgoingPipe, setOutgoingPipe] = useState<ActivePipeTask | null>(null);
  const [uploadTasks, setUploadTasks] = useState<TempUploadTask[]>([]);
  const [textTargetPeer, setTextTargetPeer] = useState<PeerInfo | null>(null);
  const [pickupItem, setPickupItem] = useState<TempItem | null>(null);
  const [qrState, setQrState] = useState<{
    open: boolean;
    title: string;
    subtitle: string;
    urls: string[];
    badge?: string;
  }>({ open: false, title: '', subtitle: '', urls: [] });
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const wsRef = useRef<DropWSClient | null>(null);
  const selfRef = useRef<PeerInfo | null>(null);
  const pendingPipeFilesRef = useRef<Map<string, File>>(new Map());
  const activePipeUploadRef = useRef<Map<string, PipeUploadHandle>>(new Map());
  const toastIdRef = useRef(1);

  selfRef.current = self;

  const notify = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  // Theme class sync
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    window.localStorage.setItem(LS_THEME_KEY, dark ? 'dark' : 'light');
  }, [dark]);

  // Persist transfer mode preference
  const handleChangeMode = useCallback((mode: TransferMode) => {
    setTransferMode(mode);
    window.localStorage.setItem(LS_MODE_KEY, mode);
  }, []);

  // Fetch server config once
  useEffect(() => {
    fetchServerInfo()
      .then((cfg) => {
        setInfo(cfg);
        setStorage({ used: cfg.usedStorage, max: cfg.maxStorage });
        setTtlSeconds(cfg.defaultTtlSeconds || 1800);
      })
      .catch(() => {
        notify('无法获取服务配置，请检查网络连接', 'error');
      });
  }, [notify]);

  // Sync URL query param when room changes
  const handleChangeRoom = useCallback((nextRoom: string) => {
    const normalized = nextRoom.trim().toLowerCase() || 'lobby';
    setRoom(normalized);
    const url = new URL(window.location.href);
    if (normalized === 'lobby') {
      url.searchParams.delete('room');
    } else {
      url.searchParams.set('room', normalized);
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  // Start pipe upload once server confirms receiver attached its HTTP download stream
  const startPipePush = useCallback(
    (pipeId: string, uploadUrl: string) => {
      const file = pendingPipeFilesRef.current.get(pipeId);
      if (!file) return;

      const startedAt = performance.now();
      setOutgoingPipe((prev) =>
        prev && prev.id === pipeId ? { ...prev, status: 'streaming' } : prev
      );

      const handle = streamPipeUpload(uploadUrl, file, (loaded, total) => {
        const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
        const speedBps = loaded / elapsedSec;
        setOutgoingPipe((prev) =>
          prev && prev.id === pipeId
            ? {
                ...prev,
                status: 'streaming',
                bytesTransferred: loaded,
                totalBytes: total || file.size,
                speedBps,
              }
            : prev
        );
      });

      activePipeUploadRef.current.set(pipeId, handle);
      handle.promise
        .then((res) => {
          pendingPipeFilesRef.current.delete(pipeId);
          activePipeUploadRef.current.delete(pipeId);
          setOutgoingPipe((prev) =>
            prev && prev.id === pipeId
              ? {
                  ...prev,
                  status: 'completed',
                  bytesTransferred: res.bytesTransferred,
                }
              : prev
          );
        })
        .catch((err: Error) => {
          pendingPipeFilesRef.current.delete(pipeId);
          activePipeUploadRef.current.delete(pipeId);
          setOutgoingPipe((prev) => {
            if (!prev || prev.id !== pipeId) return prev;
            if (prev.status === 'completed' || prev.status === 'rejected' || prev.status === 'cancelled') {
              return prev;
            }
            return {
              ...prev,
              status: 'failed',
              reason: err.message,
            };
          });
        });
    },
    []
  );

  // Establish WebSocket connection for the active room
  useEffect(() => {
    const savedName = window.localStorage.getItem(LS_NAME_KEY) || '';
    const deviceType = detectLocalDeviceType();

    const client = new DropWSClient({
      room,
      name: savedName,
      deviceType,
      onStateChange: setWsState,
      onEvent: (type, rawPayload) => {
        switch (type) {
          case 'welcome': {
            const p = rawPayload as WelcomePayload;
            setSelf(p.self);
            setPeers(p.peers || []);
            setItems(p.items || []);
            if (p.storage) setStorage(p.storage);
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
            break;
          }
          case 'peer_updated': {
            const peer = rawPayload as PeerInfo;
            setPeers((prev) => prev.map((x) => (x.id === peer.id ? peer : x)));
            if (selfRef.current?.id === peer.id) {
              setSelf(peer);
            }
            break;
          }
          case 'item_added': {
            const item = rawPayload as TempItem;
            setItems((prev) => {
              if (prev.some((x) => x.id === item.id)) return prev;
              return [item, ...prev];
            });
            if (item.senderId !== selfRef.current?.id) {
              const prefix = item.targetPeerId ? '收到定向发送的' : '房间收到新的';
              notify(
                `${prefix}${item.kind === 'text' ? '文本' : `文件「${item.name}」`}`,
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
            if (reason === 'burned') {
              notify('文件已达下载次数上限并自动销毁', 'info');
            } else if (reason === 'evicted') {
              notify('暂存配额已满，系统已自动清理最旧的临时文件', 'info');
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
            setIncomingOffer({
              id: ev.pipe.id,
              direction: 'incoming',
              offer: ev.pipe,
              downloadUrl: ev.downloadUrl,
              status: 'waiting_accept',
              bytesTransferred: 0,
              totalBytes: ev.pipe.fileSize,
              speedBps: 0,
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
            setIncomingOffer((prev) =>
              prev && prev.id === ev.id
                ? {
                    ...prev,
                    status: 'streaming',
                    bytesTransferred: ev.bytesTransferred,
                    totalBytes: ev.totalBytes || prev.totalBytes,
                  }
                : prev
            );
            setOutgoingPipe((prev) =>
              prev && prev.id === ev.id
                ? {
                    ...prev,
                    status: 'streaming',
                    bytesTransferred: Math.max(prev.bytesTransferred, ev.bytesTransferred),
                    totalBytes: ev.totalBytes || prev.totalBytes,
                  }
                : prev
            );
            break;
          }
          case 'pipe_completed': {
            const ev = rawPayload as PipeCompletedEvent;
            pendingPipeFilesRef.current.delete(ev.id);
            activePipeUploadRef.current.delete(ev.id);
            setIncomingOffer((prev) =>
              prev && prev.id === ev.id
                ? { ...prev, status: 'completed', bytesTransferred: ev.bytesTransferred }
                : prev
            );
            setOutgoingPipe((prev) =>
              prev && prev.id === ev.id
                ? { ...prev, status: 'completed', bytesTransferred: ev.bytesTransferred }
                : prev
            );
            notify('零落盘直通传输完成', 'success');
            break;
          }
          case 'pipe_rejected': {
            const ev = rawPayload as PipeRejectedEvent;
            pendingPipeFilesRef.current.delete(ev.id);
            setOutgoingPipe((prev) =>
              prev && prev.id === ev.id
                ? { ...prev, status: 'rejected', reason: ev.reason }
                : prev
            );
            notify(ev.reason || '对方拒绝了传输', 'info');
            break;
          }
          case 'pipe_closed': {
            const ev = rawPayload as PipeClosedEvent;
            const handle = activePipeUploadRef.current.get(ev.id);
            if (handle) {
              handle.abort();
              activePipeUploadRef.current.delete(ev.id);
            }
            pendingPipeFilesRef.current.delete(ev.id);
            setIncomingOffer((prev) =>
              prev && prev.id === ev.id
                ? { ...prev, status: ev.status, reason: ev.reason }
                : prev
            );
            setOutgoingPipe((prev) =>
              prev && prev.id === ev.id
                ? { ...prev, status: ev.status, reason: ev.reason }
                : prev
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
  }, [room, notify, startPipePush]);

  const handleRenameSelf = useCallback(
    (name: string) => {
      window.localStorage.setItem(LS_NAME_KEY, name);
      wsRef.current?.rename(name);
      notify(`设备昵称已更新为「${name}」`, 'success');
    },
    [notify]
  );

  // Upload one or more files in temporary storage mode
  const enqueueTempUploads = useCallback(
    (files: File[], targetPeer?: PeerInfo) => {
      const currentSelf = selfRef.current;
      files.forEach((file) => {
        if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
          notify(`「${file.name}」超过单文件上限`, 'error');
          return;
        }
        const taskId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const startedAt = performance.now();

        const handle = uploadTempFile({
          file,
          room,
          senderId: currentSelf?.id || '',
          senderName: currentSelf?.displayName || '',
          targetPeerId: targetPeer?.id,
          ttlSeconds,
          maxDownloads,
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
            targetName: targetPeer?.displayName,
            loaded: 0,
            total: file.size,
            speedBps: 0,
            abort: handle.abort,
          },
        ]);

        handle.promise
          .then((item) => {
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            setItems((prev) => (prev.some((x) => x.id === item.id) ? prev : [item, ...prev]));
            notify(
              targetPeer
                ? `已发送「${item.name}」给 ${targetPeer.displayName}`
                : `已投放「${item.name}」（取件码 ${item.code}）`,
              'success'
            );
          })
          .catch((err: Error) => {
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            notify(err.message, 'error');
          });
      });
    },
    [info, room, ttlSeconds, maxDownloads, notify]
  );

  // Directed send from PeerRadar: chooses zero-disk pipe or temp mode based on toggle
  const handleSendFilesToPeer = useCallback(
    async (peer: PeerInfo, files: File[]) => {
      if (files.length === 0) return;

      if (transferMode === 'temp') {
        enqueueTempUploads(files, peer);
        return;
      }

      // Zero-disk pipe mode handles 1 stream at a time; gracefully fall back to temp mode for multi-file drop
      if (files.length > 1) {
        notify('多文件批量定向发送已自动切换为临时暂存模式', 'info');
        enqueueTempUploads(files, peer);
        return;
      }

      const file = files[0];
      if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
        notify(`「${file.name}」超过单文件上限`, 'error');
        return;
      }
      if (
        outgoingPipe &&
        (outgoingPipe.status === 'waiting_accept' ||
          outgoingPipe.status === 'waiting_upload' ||
          outgoingPipe.status === 'streaming')
      ) {
        notify('当前已有一个正在进行的直通任务，请等待完成或取消后再发起', 'error');
        return;
      }

      const currentSelf = selfRef.current;
      if (!currentSelf) {
        notify('尚未连接到局域网房间，请稍后重试', 'error');
        return;
      }

      try {
        const res = await createPipeOffer({
          room,
          senderId: currentSelf.id,
          senderName: currentSelf.displayName,
          targetPeerId: peer.id,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || 'application/octet-stream',
        });

        pendingPipeFilesRef.current.set(res.pipe.id, file);
        setOutgoingPipe({
          id: res.pipe.id,
          direction: 'outgoing',
          offer: res.pipe,
          status: 'waiting_accept',
          bytesTransferred: 0,
          totalBytes: file.size,
          speedBps: 0,
        });
        notify(`已向 ${peer.displayName} 发起零落盘直通邀请`, 'info');
      } catch (err) {
        notify((err as Error).message, 'error');
      }
    },
    [transferMode, enqueueTempUploads, info, outgoingPipe, room, notify]
  );

  const handleSendText = useCallback(
    async (content: string, targetPeer?: PeerInfo) => {
      const currentSelf = selfRef.current;
      try {
        const item = await createTextSnippet({
          room,
          senderId: currentSelf?.id || '',
          senderName: currentSelf?.displayName || '',
          targetPeerId: targetPeer?.id,
          content,
          ttlSeconds,
        });
        setItems((prev) => (prev.some((x) => x.id === item.id) ? prev : [item, ...prev]));
        notify(
          targetPeer ? `已发送文本给 ${targetPeer.displayName}` : '文本已发送到房间暂存栏',
          'success'
        );
      } catch (err) {
        notify((err as Error).message, 'error');
      }
    },
    [room, ttlSeconds, notify]
  );

  // Global Ctrl+V paste support (images/files or plain text when not focused in inputs)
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
        enqueueTempUploads(pastedFiles);
        return;
      }

      const text = cd.getData('text/plain');
      if (text && text.trim()) {
        e.preventDefault();
        void handleSendText(text);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [enqueueTempUploads, handleSendText]);

  const handleDeleteItem = useCallback(
    async (item: TempItem) => {
      try {
        await deleteTempItem(item.id, room);
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        notify('已立即销毁', 'success');
      } catch (err) {
        notify((err as Error).message, 'error');
      }
    },
    [room, notify]
  );

  const handleLookupCode = useCallback(
    async (code: string) => {
      try {
        const found = await lookupByCode(code);
        setPickupItem(found);
      } catch (err) {
        notify((err as Error).message, 'error');
      }
    },
    [notify]
  );

  const handleAcceptPipe = useCallback((task: ActivePipeTask) => {
    if (!task.downloadUrl) return;
    setIncomingOffer((prev) =>
      prev && prev.id === task.id ? { ...prev, status: 'waiting_upload' } : prev
    );
    triggerNativeDownload(task.downloadUrl);
  }, []);

  const handleRejectPipe = useCallback(
    async (task: ActivePipeTask) => {
      setIncomingOffer(null);
      try {
        await rejectPipeOffer(task.id, selfRef.current?.id || '');
      } catch (err) {
        notify((err as Error).message, 'error');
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
      pendingPipeFilesRef.current.delete(task.id);
      try {
        await cancelPipeSession(task.id, selfRef.current?.id || '');
      } catch {
        // ignore already closed
      }
      if (task.direction === 'incoming') {
        setIncomingOffer(null);
      } else {
        setOutgoingPipe(null);
      }
      notify('已取消直通传输', 'info');
    },
    [notify]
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
        title: `扫码直接下载`,
        subtitle: item.name,
        urls,
        badge: `取件码 ${item.code}`,
      });
    },
    [lanBaseUrls]
  );

  return (
    <div className="min-h-screen flex flex-col">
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

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 sm:py-7">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Left: PairDrop-style Peer Radar */}
          <div className="lg:col-span-6 flex flex-col">
            <PeerRadar
              self={self}
              peers={peers}
              transferMode={transferMode}
              onChangeMode={handleChangeMode}
              onSendFilesToPeer={(peer, files) => void handleSendFilesToPeer(peer, files)}
              onOpenTextToPeer={setTextTargetPeer}
              onRenameSelf={handleRenameSelf}
              onOpenLanQr={openLanQr}
            />
          </div>

          {/* Right: Room Public Composer & Auto-Expiring Feed */}
          <div className="lg:col-span-6 flex flex-col gap-5">
            <DropComposer
              maxFileSize={info?.maxFileSize ?? 5 * 1024 * 1024 * 1024}
              ttlSeconds={ttlSeconds}
              maxDownloads={maxDownloads}
              onChangeTtl={setTtlSeconds}
              onChangeMaxDownloads={setMaxDownloads}
              onUploadRoomFiles={(files) => enqueueTempUploads(files)}
              onSendRoomText={(content) => handleSendText(content)}
              onLookupCode={handleLookupCode}
            />

            <RoomFeed
              items={items}
              selfId={self?.id || ''}
              onDelete={(item) => void handleDeleteItem(item)}
              onShowItemQr={openItemQr}
              onNotify={notify}
            />
          </div>
        </div>
      </main>

      <footer className="py-4 text-center text-[11px] text-slate-400 dark:text-slate-500">
        Drop v{info?.version || '1.0.0'} · HTTP/HTTPS 全兼容 · 双模式局域网临时传输（零落盘直通 + 自动清理暂存）
      </footer>

      <TransferModal
        incomingOffer={incomingOffer}
        outgoingPipe={outgoingPipe}
        uploadTasks={uploadTasks}
        textTargetPeer={textTargetPeer}
        pickupItem={pickupItem}
        onAcceptPipe={handleAcceptPipe}
        onRejectPipe={(task) => void handleRejectPipe(task)}
        onCancelPipe={(task) => void handleCancelPipe(task)}
        onDismissPipe={(dir) => {
          if (dir === 'incoming') setIncomingOffer(null);
          else setOutgoingPipe(null);
        }}
        onCloseTextModal={() => setTextTargetPeer(null)}
        onSubmitPeerText={(peer, content) => handleSendText(content, peer)}
        onClosePickup={() => setPickupItem(null)}
        onCopyText={(content) => {
          void copyTextSafe(content).then((ok) =>
            notify(ok ? '文本已复制' : '复制失败', ok ? 'success' : 'error')
          );
        }}
      />

      <QrModal
        open={qrState.open}
        title={qrState.title}
        subtitle={qrState.subtitle}
        urls={qrState.urls}
        badge={qrState.badge}
        onClose={() => setQrState((prev) => ({ ...prev, open: false }))}
        onNotify={notify}
      />

      <ToastStack toasts={toasts} />
    </div>
  );
}
