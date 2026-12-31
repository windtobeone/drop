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
import { ToastStack, type ActiveToast, type ToastVariant } from './components/ToastStack';
import { HigTooltip } from './components/HigTooltip';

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
  const pendingPipeFilesRef = useRef<Map<string, File>>(new Map());
  const activePipeUploadRef = useRef<Map<string, PipeUploadHandle>>(new Map());
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  selfRef.current = self;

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
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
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
    const url = new URL(window.location.href);
    if (normalized === 'lobby') {
      url.searchParams.delete('room');
    } else {
      url.searchParams.set('room', normalized);
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const startPipePush = useCallback((pipeId: string, uploadUrl: string) => {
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
          if (
            prev.status === 'completed' ||
            prev.status === 'rejected' ||
            prev.status === 'cancelled'
          ) {
            return prev;
          }
          return {
            ...prev,
            status: 'failed',
            reason: err.message,
          };
        });
      });
  }, []);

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
            notify('零落盘直通传输已完成', 'success');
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
      notify(`设备昵称已更新为“${name}”`, 'success');
    },
    [notify]
  );

  const enqueueTempUploads = useCallback(
    (files: File[], targetPeer?: PeerInfo) => {
      const currentSelf = selfRef.current;
      files.forEach((file) => {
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
                ? `已发送“${item.name}”给 ${targetPeer.displayName}`
                : `已投放“${item.name}”（取件码 #${item.code}）`,
              'success'
            );
          })
          .catch((err: Error) => {
            setUploadTasks((prev) => prev.filter((t) => t.id !== taskId));
            notify(err.message, 'destructive');
          });
      });
    },
    [info, room, ttlSeconds, maxDownloads, notify]
  );

  const handleSendFilesToPeer = useCallback(
    async (peer: PeerInfo, files: File[]) => {
      if (files.length === 0) return;

      if (transferMode === 'temp') {
        enqueueTempUploads(files, peer);
        return;
      }

      if (files.length > 1) {
        notify('多文件批量发送已自动切换为临时暂存模式', 'info');
        enqueueTempUploads(files, peer);
        return;
      }

      const file = files[0];
      if (info && info.maxFileSize > 0 && file.size > info.maxFileSize) {
        notify(`无法发送“${file.name}”：超过单文件大小上限`, 'destructive');
        return;
      }
      if (
        outgoingPipe &&
        (outgoingPipe.status === 'waiting_accept' ||
          outgoingPipe.status === 'waiting_upload' ||
          outgoingPipe.status === 'streaming')
      ) {
        notify('当前已有正在进行的直通任务，请完成后再发起新传输', 'destructive');
        return;
      }

      const currentSelf = selfRef.current;
      if (!currentSelf) {
        notify('尚未连接到局域网房间，请稍后重试', 'destructive');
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
      } catch (err) {
        notify((err as Error).message, 'destructive');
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
          targetPeer ? `已发送纯文本给 ${targetPeer.displayName}` : '纯文本已发送到房间暂存栏',
          'success'
        );
      } catch (err) {
        notify((err as Error).message, 'destructive');
      }
    },
    [room, ttlSeconds, notify]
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

  const handleConfirmDelete = useCallback(
    async (item: TempItem) => {
      setDeletingItem(true);
      try {
        await deleteTempItem(item.id, room);
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        setDeleteTarget(null);
        notify('暂存条目已销毁', 'success');
      } catch (err) {
        notify((err as Error).message, 'destructive');
      } finally {
        setDeletingItem(false);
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
        notify((err as Error).message, 'destructive');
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
        title: '扫码直接下载',
        subtitle: item.name,
        urls,
        badge: `取件码 ${item.code}`,
      });
    },
    [lanBaseUrls]
  );

  return (
    <div className="min-h-screen flex flex-col bg-bg-canvas text-text-primary">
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
              transferMode={transferMode}
              onChangeMode={handleChangeMode}
              onSendFilesToPeer={(peer, files) => void handleSendFilesToPeer(peer, files)}
              onOpenTextToPeer={setTextTargetPeer}
              onRenameSelf={handleRenameSelf}
              onOpenLanQr={openLanQr}
            />
          </div>

          <div className="lg:col-span-6 flex flex-col gap-5 min-w-0">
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
        incomingOffer={incomingOffer}
        outgoingPipe={outgoingPipe}
        uploadTasks={uploadTasks}
        textTargetPeer={textTargetPeer}
        pickupItem={pickupItem}
        deleteTarget={deleteTarget}
        deletingItem={deletingItem}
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
            notify(
              ok ? '已复制文本内容' : '无法写入剪贴板，请手动复制',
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
