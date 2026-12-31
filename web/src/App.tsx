import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PeerInfo, ServerConfigInfo, TempItem, TransferMode } from './types/api';
import { fetchServerInfo } from './lib/api';
import { copyTextSafe } from './lib/clipboard';
import { detectLocalDeviceType } from './lib/format';
import { safeGetLocal, safeSetLocal } from './lib/storage';
import { useDropRoom, type DropRoomEventHandlers } from './hooks/useDropRoom';
import { useTempTransfers } from './hooks/useTempTransfers';
import { usePipeTransfers } from './hooks/usePipeTransfers';
import { HeaderBar } from './components/HeaderBar';
import { PeerRadar } from './components/PeerRadar';
import { DropComposer } from './components/DropComposer';
import { RoomFeed } from './components/RoomFeed';
import { TransferModal } from './components/TransferModal';
import { QrModal } from './components/QrModal';
import { ToastStack, type ActiveToast, type ToastVariant } from './components/ToastStack';
import { HigTooltip } from './components/HigTooltip';

const LS_THEME_KEY = 'drop.theme';
const LS_MODE_KEY = 'drop.transferMode';
const LS_VISIBILITY_KEY = 'drop.composerVisibility';

function getInitialDark(): boolean {
  const saved = safeGetLocal(LS_THEME_KEY);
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

  if (!isLoopbackOrigin) add(origin);
  for (const u of info?.lanUrls || []) add(u);
  if (isLoopbackOrigin) add(origin);
  return out;
}

export default function App() {
  const [info, setInfo] = useState<ServerConfigInfo | null>(null);
  const [dark, setDark] = useState<boolean>(getInitialDark);
  const [transferMode, setTransferMode] = useState<TransferMode>(() =>
    safeGetLocal(LS_MODE_KEY) === 'temp' ? 'temp' : 'pipe'
  );
  const [ttlSeconds, setTtlSeconds] = useState<number>(1800);
  const [maxDownloads, setMaxDownloads] = useState<number>(0);
  const [composerVisibility, setComposerVisibility] = useState<'public' | 'code'>(() =>
    safeGetLocal(LS_VISIBILITY_KEY) === 'code' ? 'code' : 'public'
  );
  const [textTargetPeers, setTextTargetPeers] = useState<PeerInfo[]>([]);
  const [qrState, setQrState] = useState<{
    open: boolean;
    title: string;
    subtitle: string;
    urls: string[];
    badge?: string;
  }>({ open: false, title: '', subtitle: '', urls: [] });

  // Strict single-slot HIG Toast state
  const [activeToast, setActiveToast] = useState<ActiveToast | null>(null);
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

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

  // Sync HIG data-theme attribute & Tailwind dark class
  useEffect(() => {
    const themeValue = dark ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', themeValue);
    document.documentElement.classList.toggle('dark', dark);
    safeSetLocal(LS_THEME_KEY, themeValue);
  }, [dark]);

  const roomEventsRef = useRef<DropRoomEventHandlers>({});
  const dropRoom = useDropRoom(roomEventsRef);

  const tempTransfers = useTempTransfers({
    room: dropRoom.room,
    self: dropRoom.self,
    selfRef: dropRoom.selfRef,
    currentRoomRef: dropRoom.currentRoomRef,
    info,
    ttlSeconds,
    maxDownloads,
    composerVisibility,
    setItems: dropRoom.setItems,
    clearSelectedPeers: dropRoom.handleClearSelection,
    notify,
  });

  const pipeTransfers = usePipeTransfers({
    room: dropRoom.room,
    transferMode,
    info,
    wsRef: dropRoom.wsRef,
    selfRef: dropRoom.selfRef,
    peersRef: dropRoom.peersRef,
    currentRoomRef: dropRoom.currentRoomRef,
    enqueueTempUploads: tempTransfers.enqueueTempUploads,
    clearSelectedPeers: dropRoom.handleClearSelection,
    notify,
  });

  // Wire room/WS events synchronously every render to avoid WS reconnects or stale closures.
  roomEventsRef.current = {
    onWelcomeReconnect: pipeTransfers.pruneWaitingPipesOnReconnect,
    onPeerUpdated: (peer) => {
      tempTransfers.syncPeerNameInPopups(peer);
      pipeTransfers.syncPeerNameInPipes(peer);
    },
    onItemRemoved: tempTransfers.forgetDeleteToken,
    onPipeEvent: pipeTransfers.handlePipeEvent,
    onBeforeRoomChange: () => {
      pipeTransfers.resetAllPipes();
      tempTransfers.resetTempTransfers();
      setTextTargetPeers([]);
      setQrState((prev) => ({ ...prev, open: false }));
    },
  };

  useEffect(() => {
    fetchServerInfo()
      .then((cfg) => {
        setInfo(cfg);
        dropRoom.setStorage({ used: cfg.usedStorage, max: cfg.maxStorage });
        setTtlSeconds(cfg.defaultTtlSeconds || 1800);
      })
      .catch(() => {
        notify('无法获取服务配置，请检查局域网连接后刷新重试', 'destructive');
      });
  }, [notify, dropRoom.setStorage]);

  const handleChangeVisibility = useCallback((v: 'public' | 'code') => {
    setComposerVisibility(v);
    safeSetLocal(LS_VISIBILITY_KEY, v);
  }, []);

  const handleChangeMode = useCallback((mode: TransferMode) => {
    setTransferMode(mode);
    safeSetLocal(LS_MODE_KEY, mode);
  }, []);

  const lanBaseUrls = useMemo(() => buildLanBaseUrls(info), [info]);

  const openLanQr = useCallback(() => {
    const suffix = dropRoom.room === 'lobby' ? '' : `/?room=${encodeURIComponent(dropRoom.room)}`;
    const urls = lanBaseUrls.map((base) => `${base}${suffix}`);
    setQrState({
      open: true,
      title: dropRoom.room === 'lobby' ? '扫码加入局域网大厅' : `扫码加入房间 #${dropRoom.room}`,
      subtitle: '同一局域网下的手机扫码即可立即发现并互传文件',
      urls,
    });
  }, [lanBaseUrls, dropRoom.room]);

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

  const copyWithFallbackNotice = useCallback(
    async (value: string) => {
      const ok = await copyTextSafe(value);
      if (!ok) {
        notify('无法写入剪贴板，请手动复制', 'destructive');
      }
      return ok;
    },
    [notify]
  );

  const isMobileDevice = (dropRoom.self?.deviceType || detectLocalDeviceType()) !== 'desktop';

  return (
    <div className="min-h-screen flex flex-col bg-bg-canvas text-text-primary drop-page-shell">
      <HeaderBar
        room={dropRoom.room}
        defaultRoom={info?.defaultRoom || 'lobby'}
        wsState={dropRoom.wsState}
        peerCount={dropRoom.peers.length}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        onChangeRoom={dropRoom.handleChangeRoom}
        onOpenLanQr={openLanQr}
        onNotify={notify}
      />

      <main className="hig-main mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <div className="lg:col-span-6 flex flex-col min-w-0">
            <PeerRadar
              self={dropRoom.self}
              peers={dropRoom.peers}
              selectedPeerIds={dropRoom.selectedPeerIds}
              transferMode={transferMode}
              isMobileDevice={isMobileDevice}
              onChangeMode={handleChangeMode}
              onToggleSelectPeer={dropRoom.handleToggleSelectPeer}
              onSetSelectedPeerIds={dropRoom.setSelectedPeerIds}
              onSelectAllPeers={dropRoom.handleSelectAllPeers}
              onClearSelection={dropRoom.handleClearSelection}
              onSendFilesToPeers={(targets, files) =>
                void pipeTransfers.handleSendFilesToPeers(targets, files)
              }
              onOpenTextToPeers={setTextTargetPeers}
              onRenameSelf={dropRoom.handleRenameSelf}
              onOpenLanQr={openLanQr}
            />
          </div>

          <div className="lg:col-span-6 flex flex-col gap-5 min-w-0">
            <DropComposer
              maxFileSize={info?.maxFileSize ?? 5 * 1024 * 1024 * 1024}
              ttlSeconds={ttlSeconds}
              maxTtlSeconds={info?.maxTtlSeconds ?? 86400}
              maxDownloads={maxDownloads}
              visibility={composerVisibility}
              isMobileDevice={isMobileDevice}
              onChangeTtl={setTtlSeconds}
              onChangeMaxDownloads={setMaxDownloads}
              onChangeVisibility={handleChangeVisibility}
              onUploadRoomFiles={(files, customCode) =>
                tempTransfers.enqueueTempUploads(files, [], {
                  visibility: composerVisibility,
                  customCode,
                })
              }
              onSendRoomText={(content, customCode) =>
                tempTransfers.handleSendText(content, [], {
                  visibility: composerVisibility,
                  customCode,
                })
              }
            />

            <RoomFeed
              items={dropRoom.items}
              storage={dropRoom.storage}
              selfId={dropRoom.self?.id || ''}
              canDeleteItem={tempTransfers.canDeleteItem}
              onRequestDelete={tempTransfers.setDeleteTarget}
              onShowItemQr={openItemQr}
              onLookupCode={tempTransfers.handleLookupCode}
              onNotify={notify}
            />
          </div>
        </div>
      </main>

      <footer className="py-4 text-center hig-caption">
        Drop v{info?.version || '1.0.0'} · HTTP / HTTPS 全兼容 · 零落盘直通与自动清理暂存
      </footer>

      <TransferModal
        incomingOffers={pipeTransfers.incomingOffers}
        outgoingPipes={pipeTransfers.outgoingPipes}
        uploadTasks={tempTransfers.uploadTasks}
        textTargetPeers={textTargetPeers}
        pickupItem={tempTransfers.pickupItem}
        createdPrivateItem={tempTransfers.createdPrivateItem}
        deleteTarget={tempTransfers.deleteTarget}
        deletingItem={tempTransfers.deletingItem}
        isMobileDevice={isMobileDevice}
        hasFloatingBatchBar={dropRoom.selectedPeerIds.length > 0}
        activeIncomingSessionIds={pipeTransfers.activeIncomingSessionIds}
        batchMode={pipeTransfers.batchMode}
        batchZip={pipeTransfers.batchZip}
        batchZipError={pipeTransfers.batchZipError}
        onAcceptPipe={pipeTransfers.handleAcceptPipe}
        onRejectPipe={(task) => void pipeTransfers.handleRejectPipe(task)}
        onCancelPipe={(task) => void pipeTransfers.handleCancelPipe(task)}
        onDismissIncoming={pipeTransfers.handleDismissIncoming}
        onAcceptBatch={(selected, rejected, mode) =>
          void pipeTransfers.handleAcceptBatch(selected, rejected, mode)
        }
        onRejectBatch={(tasks) => void pipeTransfers.handleRejectBatch(tasks)}
        onCancelBatch={(tasks) => void pipeTransfers.handleCancelBatch(tasks)}
        onDismissBatch={pipeTransfers.handleDismissBatch}
        onDismissOutgoing={pipeTransfers.handleDismissOutgoing}
        onClearFinishedOutgoing={pipeTransfers.handleClearFinishedOutgoing}
        onDockHoverChange={pipeTransfers.setDockHovered}
        onCloseTextModal={() => setTextTargetPeers([])}
        onSubmitPeersText={(targets, content) => tempTransfers.handleSendText(content, targets)}
        onClosePickup={() => tempTransfers.setPickupItem(null)}
        onCloseCreatedPrivate={() => tempTransfers.setCreatedPrivateItem(null)}
        onShowPrivateItemQr={openItemQr}
        onCopyText={copyWithFallbackNotice}
        onCopyCode={copyWithFallbackNotice}
        onCancelDelete={() => {
          if (!tempTransfers.deletingItem) tempTransfers.setDeleteTarget(null);
        }}
        onConfirmDelete={tempTransfers.handleConfirmDelete}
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
