import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  QrCode,
  Send,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { PeerInfo, PipeOffer, TempItem } from '../types/api';
import { DESKTOP_ZIP_MAX_BYTES, MOBILE_ZIP_MAX_BYTES } from '../lib/zip';
import { formatBytes, formatSpeed } from '../lib/format';
import { HigDialog } from './HigDialog';

export interface ActivePipeTask {
  id: string;
  direction: 'outgoing' | 'incoming';
  offer: PipeOffer;
  downloadUrl?: string;
  savedBlobUrl?: string;
  status:
    | 'waiting_accept'
    | 'waiting_upload'
    | 'streaming'
    | 'completed'
    | 'rejected'
    | 'cancelled'
    | 'failed';
  bytesTransferred: number;
  totalBytes: number;
  speedBps: number;
  reason?: string;
}

export interface BatchZipResult {
  url: string;
  fileName: string;
  count: number;
  totalBytes: number;
}

export interface TempUploadTask {
  id: string;
  fileName: string;
  targetName?: string;
  loaded: number;
  total: number;
  speedBps: number;
  abort: () => void;
}

interface TransferModalProps {
  incomingOffers: ActivePipeTask[];
  outgoingPipes: ActivePipeTask[];
  uploadTasks: TempUploadTask[];
  textTargetPeers: PeerInfo[];
  pickupItem: TempItem | null;
  createdPrivateItem: TempItem | null;
  deleteTarget: TempItem | null;
  deletingItem: boolean;
  isMobileDevice: boolean;
  hasFloatingBatchBar: boolean;
  activeIncomingSessionIds: string[] | null;
  batchMode: 'zip' | 'sequential' | null;
  batchZip: BatchZipResult | null;
  batchZipError: string | null;
  onAcceptPipe: (task: ActivePipeTask) => void;
  onRejectPipe: (task: ActivePipeTask) => void;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissIncoming: (pipeId: string) => void;
  onAcceptBatch: (
    selected: ActivePipeTask[],
    rejected: ActivePipeTask[],
    mode: 'zip' | 'sequential'
  ) => void;
  onRejectBatch: (tasks: ActivePipeTask[]) => void;
  onCancelBatch: (tasks: ActivePipeTask[]) => void;
  onDismissBatch: (taskIds: string[]) => void;
  onDismissOutgoing: (pipeId: string) => void;
  onCloseTextModal: () => void;
  onSubmitPeersText: (peers: PeerInfo[], content: string) => Promise<void>;
  onClosePickup: () => void;
  onCloseCreatedPrivate: () => void;
  onShowPrivateItemQr: (item: TempItem) => void;
  onCopyText: (content: string) => Promise<boolean>;
  onCopyCode: (code: string) => Promise<boolean>;
  onCancelDelete: () => void;
  onConfirmDelete: (item: TempItem) => Promise<void>;
}

const PEER_TEXT_HINT = '仅所选接收方与本机可见，纯内存暂存并在到期后自动清理';

export const TransferModal: React.FC<TransferModalProps> = ({
  incomingOffers,
  outgoingPipes,
  uploadTasks,
  textTargetPeers,
  pickupItem,
  createdPrivateItem,
  deleteTarget,
  deletingItem,
  isMobileDevice,
  hasFloatingBatchBar,
  activeIncomingSessionIds,
  batchMode,
  batchZip,
  batchZipError,
  onAcceptPipe,
  onRejectPipe,
  onCancelPipe,
  onDismissIncoming,
  onAcceptBatch,
  onRejectBatch,
  onCancelBatch,
  onDismissBatch,
  onDismissOutgoing,
  onCloseTextModal,
  onSubmitPeersText,
  onClosePickup,
  onCloseCreatedPrivate,
  onShowPrivateItemQr,
  onCopyText,
  onCopyCode,
  onCancelDelete,
  onConfirmDelete,
}) => {
  const [peerText, setPeerText] = useState('');
  const [peerTextError, setPeerTextError] = useState('');
  const [sendingPeerText, setSendingPeerText] = useState(false);
  const [copiedPrivateCode, setCopiedPrivateCode] = useState(false);
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(() => new Set());

  const peerTextRef = useRef<HTMLTextAreaElement | null>(null);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setCopiedPrivateCode(false);
  }, [createdPrivateItem?.id]);

  // Once user accepts a single or batch transfer, pin activeBatch strictly to that snapshot
  // so newly arriving offers from the same sender queue separately without deadlocking this modal.
  const pinnedIdSet = activeIncomingSessionIds ? new Set(activeIncomingSessionIds) : null;
  const primarySenderId = incomingOffers[0]?.offer.senderId || '';
  const activeBatch = pinnedIdSet
    ? incomingOffers.filter((x) => pinnedIdSet.has(x.id))
    : primarySenderId
      ? incomingOffers.filter((x) => x.offer.senderId === primarySenderId)
      : [];
  const otherSendersCount = Math.max(0, incomingOffers.length - activeBatch.length);
  const isBatchView = activeBatch.length > 1 || (activeBatch.length > 0 && batchMode !== null);
  const activeSingle = !isBatchView ? activeBatch[0] || null : null;

  useEffect(() => {
    setDeselectedIds(new Set());
  }, [primarySenderId, activeBatch.length === 0]);

  const waitingBatchTasks = activeBatch.filter((t) => t.status === 'waiting_accept');
  const streamingBatchTasks = activeBatch.filter(
    (t) => t.status === 'waiting_upload' || t.status === 'streaming'
  );
  const batchPhase: 'select' | 'active' | 'done' =
    batchMode === null && streamingBatchTasks.length === 0 && waitingBatchTasks.length > 0
      ? 'select'
      : streamingBatchTasks.length > 0 || (batchMode !== null && waitingBatchTasks.length > 0)
        ? 'active'
        : 'done';

  const selectedBatchTasks = waitingBatchTasks.filter((t) => !deselectedIds.has(t.id));
  const unselectedBatchTasks = waitingBatchTasks.filter((t) => deselectedIds.has(t.id));
  const allBatchSelected =
    waitingBatchTasks.length > 0 && selectedBatchTasks.length === waitingBatchTasks.length;
  const selectedTotalBytes = selectedBatchTasks.reduce((sum, t) => sum + t.offer.fileSize, 0);
  const zipMaxBytes = isMobileDevice ? MOBILE_ZIP_MAX_BYTES : DESKTOP_ZIP_MAX_BYTES;
  const zipExceedsLimit = selectedTotalBytes > zipMaxBytes;

  const batchTotalBytes = activeBatch.reduce((sum, t) => sum + t.totalBytes, 0);
  const batchTransferredBytes = activeBatch.reduce(
    (sum, t) => sum + (t.status === 'completed' ? t.totalBytes : t.bytesTransferred),
    0
  );
  const batchSpeedBps = activeBatch.reduce(
    (sum, t) => sum + (t.status === 'streaming' ? t.speedBps : 0),
    0
  );
  const batchCompletedCount = activeBatch.filter((t) => t.status === 'completed').length;
  const batchFailedCount = activeBatch.filter(
    (t) => t.status === 'failed' || t.status === 'cancelled'
  ).length;
  const batchPct =
    batchTotalBytes > 0
      ? Math.min(100, Math.round((batchTransferredBytes / batchTotalBytes) * 100))
      : batchCompletedCount > 0 && activeBatch.length > 0
        ? Math.round((batchCompletedCount / activeBatch.length) * 100)
        : 0;

  const toggleBatchFile = (id: string) => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllBatch = () => {
    if (allBatchSelected) {
      setDeselectedIds(new Set(waitingBatchTasks.map((t) => t.id)));
    } else {
      setDeselectedIds(new Set());
    }
  };

  const validatePeerText = (val: string): string => {
    if (!val.trim()) return '请输入要定向发送的文本内容';
    return '';
  };

  const handleCloseTextDialog = () => {
    setPeerText('');
    setPeerTextError('');
    onCloseTextModal();
  };

  const handlePeerTextSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (textTargetPeers.length === 0) return;
    const err = validatePeerText(peerText);
    if (err) {
      setPeerTextError(err);
      peerTextRef.current?.focus();
      return;
    }
    if (sendingPeerText) return;
    setSendingPeerText(true);
    try {
      await onSubmitPeersText(textTargetPeers, peerText);
      setPeerText('');
      setPeerTextError('');
      onCloseTextModal();
    } catch {
      // Error notification already shown by parent; preserve draft for retry
    } finally {
      setSendingPeerText(false);
    }
  };

  const singleCanDismiss = Boolean(
    activeSingle &&
      activeSingle.status !== 'waiting_accept' &&
      activeSingle.status !== 'waiting_upload' &&
      activeSingle.status !== 'streaming'
  );

  const batchCanDismiss = isBatchView && batchPhase === 'done';

  const textModalTitle =
    textTargetPeers.length > 1
      ? `定向群发文本给 ${textTargetPeers[0].displayName} 等 ${textTargetPeers.length} 台设备`
      : textTargetPeers.length === 1
        ? `定向发送文本给 ${textTargetPeers[0].displayName}`
        : '定向发送文本';

  const textModalSubtitle =
    textTargetPeers.length > 1
      ? `接收设备：${textTargetPeers.map((p) => p.displayName).join('、')}`
      : '内容仅收发双方可见，不向房间其他设备公开';

  return (
    <>
      {/* 1. Plan B Destructive Confirmation Dialog (Cancel Left + Focused, Destructive Right) */}
      <HigDialog
        open={Boolean(deleteTarget)}
        title={
          deleteTarget
            ? `销毁“${deleteTarget.kind === 'file' ? deleteTarget.name : '文本片段'}”？`
            : '销毁暂存内容？'
        }
        size="alert"
        variant="alert-destructive"
        closeOnBackdrop={false}
        closeOnEsc={!deletingItem}
        showCloseButton={!deletingItem}
        initialFocusRef={cancelDeleteBtnRef}
        onClose={onCancelDelete}
        footer={
          deleteTarget ? (
            <>
              <button
                ref={cancelDeleteBtnRef}
                type="button"
                disabled={deletingItem}
                onClick={onCancelDelete}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                取消
              </button>
              <button
                type="button"
                aria-busy={deletingItem ? 'true' : undefined}
                onClick={() => void onConfirmDelete(deleteTarget)}
                className="hig-btn"
                data-variant="destructive"
                data-size="md"
              >
                确认销毁
              </button>
            </>
          ) : undefined
        }
      >
        <p className="hig-body text-text-secondary m-0">
          销毁后该暂存条目将从当前房间与服务器临时目录立即移除，关联取件码{' '}
          <span className="hig-mono text-text-primary">#{deleteTarget?.code}</span>{' '}
          将永久失效且无法恢复。
        </p>
      </HigDialog>

      {/* 2A. Incoming Single Zero-Disk Pipe Offer Modal */}
      <HigDialog
        open={Boolean(activeSingle)}
        title="收到零落盘直通文件"
        subtitle={
          activeSingle
            ? otherSendersCount > 0
              ? `来自 ${activeSingle.offer.senderName}（另有 ${otherSendersCount} 项待处理）`
              : `来自 ${activeSingle.offer.senderName}`
            : undefined
        }
        size="sm"
        closeOnBackdrop={false}
        closeOnEsc={singleCanDismiss}
        showCloseButton={singleCanDismiss}
        onClose={() => {
          if (activeSingle) onDismissIncoming(activeSingle.id);
        }}
        footer={
          activeSingle ? (
            activeSingle.status === 'waiting_accept' ? (
              <>
                <button
                  type="button"
                  onClick={() => onAcceptPipe(activeSingle)}
                  className="hig-btn"
                  data-variant="primary"
                  data-size="md"
                >
                  <Download className="w-4 h-4" />
                  接收文件
                </button>
                <button
                  type="button"
                  onClick={() => onRejectPipe(activeSingle)}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  拒绝传输
                </button>
              </>
            ) : activeSingle.status === 'waiting_upload' ||
              activeSingle.status === 'streaming' ? (
              <button
                type="button"
                onClick={() => onCancelPipe(activeSingle)}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                取消传输
              </button>
            ) : (
              <>
                {activeSingle.status === 'completed' && activeSingle.savedBlobUrl && (
                  <a
                    href={activeSingle.savedBlobUrl}
                    download={activeSingle.offer.fileName}
                    rel="noopener noreferrer"
                    className="hig-btn"
                    data-variant="primary"
                    data-size="md"
                  >
                    <Download className="w-4 h-4" />
                    重新保存文件
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => onDismissIncoming(activeSingle.id)}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  {otherSendersCount > 0 ? '处理下一项' : '关闭窗口'}
                </button>
              </>
            )
          ) : undefined
        }
      >
        {activeSingle && (
          <div className="space-y-4">
            <div className="hig-card-subtle">
              <div className="flex items-start justify-between gap-2">
                <div className="hig-card-title break-all">{activeSingle.offer.fileName}</div>
                <span className="hig-badge shrink-0 whitespace-nowrap" data-variant="accent">
                  内存直通
                </span>
              </div>
              <div className="hig-caption hig-tabular-nums mt-1.5">
                文件大小：{formatBytes(activeSingle.offer.fileSize)} · 内存流实时直通，服务器不留存文件
              </div>
            </div>

            {(activeSingle.status === 'waiting_upload' ||
              activeSingle.status === 'streaming') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                    {activeSingle.status === 'waiting_upload'
                      ? '正在等待发送端开始推流…'
                      : activeSingle.speedBps > 0
                        ? `正在直通接收 ${formatSpeed(activeSingle.speedBps)}`
                        : '正在高速直通接收…'}
                  </span>
                  <span className="hig-mono">
                    {activeSingle.totalBytes > 0
                      ? `${Math.min(100, Math.round((activeSingle.bytesTransferred / activeSingle.totalBytes) * 100))}%`
                      : formatBytes(activeSingle.bytesTransferred)}
                  </span>
                </div>
                <div className="h-2 drop-progress-track">
                  <div
                    className="h-full drop-progress-fill"
                    style={{
                      width: `${
                        activeSingle.totalBytes > 0
                          ? Math.min(
                              100,
                              (activeSingle.bytesTransferred / activeSingle.totalBytes) * 100
                            )
                          : 15
                      }%`,
                    }}
                  />
                </div>
                <div className="hig-caption hig-tabular-nums">
                  已接收 {formatBytes(activeSingle.bytesTransferred)} /{' '}
                  {formatBytes(activeSingle.totalBytes)}
                </div>
              </div>
            )}

            {activeSingle.status === 'completed' && (
              <div className="hig-banner" data-variant="success">
                <span className="inline-flex items-center gap-2 hig-caption text-success-text font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {activeSingle.savedBlobUrl
                    ? '直通接收已完成，已触发保存；若浏览器未自动下载，请点击下方「重新保存文件」'
                    : '直通接收已完成，浏览器已将文件保存至本地'}
                </span>
              </div>
            )}

            {(activeSingle.status === 'cancelled' || activeSingle.status === 'failed') && (
              <div className="hig-banner" data-variant="destructive">
                <span className="inline-flex items-center gap-2 hig-caption text-destructive-text font-medium">
                  <XCircle className="w-4 h-4 shrink-0" />
                  {activeSingle.reason || '直通传输已中断'}
                </span>
              </div>
            )}
          </div>
        )}
      </HigDialog>

      {/* 2B. Incoming Multi-File Batch Zero-Disk Pipe Modal (Scheme A: Checkboxes + 1-Click ZIP / Sequential) */}
      <HigDialog
        open={isBatchView}
        title={`收到 ${activeBatch.length} 个直通文件`}
        subtitle={
          activeBatch[0]
            ? otherSendersCount > 0
              ? `来自 ${activeBatch[0].offer.senderName}（另有 ${otherSendersCount} 项来自其他设备）`
              : `来自 ${activeBatch[0].offer.senderName} · 内存流实时直通，服务器不留存文件`
            : undefined
        }
        size="md"
        closeOnBackdrop={false}
        closeOnEsc={batchCanDismiss}
        showCloseButton={batchCanDismiss}
        onClose={() => {
          if (batchCanDismiss) onDismissBatch(activeBatch.map((t) => t.id));
        }}
        footer={
          isBatchView ? (
            batchPhase === 'select' ? (
              isMobileDevice && !zipExceedsLimit ? (
                <>
                  <button
                    type="button"
                    disabled={selectedBatchTasks.length === 0 || zipExceedsLimit}
                    onClick={() => onAcceptBatch(selectedBatchTasks, unselectedBatchTasks, 'zip')}
                    className="hig-btn"
                    data-variant="primary"
                    data-size="md"
                  >
                    <Archive className="w-4 h-4" />
                    打包下载所选 ({selectedBatchTasks.length})
                  </button>
                  <button
                    type="button"
                    disabled={selectedBatchTasks.length === 0}
                    onClick={() =>
                      onAcceptBatch(selectedBatchTasks, unselectedBatchTasks, 'sequential')
                    }
                    className="hig-btn"
                    data-variant="secondary"
                    data-size="md"
                  >
                    <Download className="w-4 h-4" />
                    逐个接收原文件
                  </button>
                  <button
                    type="button"
                    onClick={() => onRejectBatch(activeBatch)}
                    className="hig-btn"
                    data-variant="ghost"
                    data-size="md"
                  >
                    全部拒绝
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={selectedBatchTasks.length === 0}
                    onClick={() =>
                      onAcceptBatch(selectedBatchTasks, unselectedBatchTasks, 'sequential')
                    }
                    className="hig-btn"
                    data-variant="primary"
                    data-size="md"
                  >
                    <Download className="w-4 h-4" />
                    接收所选文件 ({selectedBatchTasks.length})
                  </button>
                  <button
                    type="button"
                    disabled={selectedBatchTasks.length === 0 || zipExceedsLimit}
                    onClick={() => onAcceptBatch(selectedBatchTasks, unselectedBatchTasks, 'zip')}
                    className="hig-btn"
                    data-variant="secondary"
                    data-size="md"
                  >
                    <Archive className="w-4 h-4" />
                    打包 ZIP 下载
                  </button>
                  <button
                    type="button"
                    onClick={() => onRejectBatch(activeBatch)}
                    className="hig-btn"
                    data-variant="ghost"
                    data-size="md"
                  >
                    全部拒绝
                  </button>
                </>
              )
            ) : batchPhase === 'active' ? (
              <button
                type="button"
                onClick={() => onCancelBatch(activeBatch)}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                取消全部传输
              </button>
            ) : (
              <>
                {batchZip && (
                  <a
                    href={batchZip.url}
                    download={batchZip.fileName}
                    rel="noopener noreferrer"
                    className="hig-btn"
                    data-variant="primary"
                    data-size="md"
                  >
                    <Archive className="w-4 h-4" />
                    重新保存 ZIP
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => onDismissBatch(activeBatch.map((t) => t.id))}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  {otherSendersCount > 0 ? '处理下一批' : '关闭窗口'}
                </button>
              </>
            )
          ) : undefined
        }
      >
        {isBatchView && (
          <div className="space-y-3">
            {/* Selection summary bar (in select phase) */}
            {batchPhase === 'select' && (
              <div className="flex items-center justify-between gap-2 pb-1">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none hig-caption text-text-primary font-medium">
                  <input
                    type="checkbox"
                    checked={allBatchSelected}
                    onChange={toggleSelectAllBatch}
                    className="hig-checkbox"
                  />
                  <span>
                    已选 {selectedBatchTasks.length} / {waitingBatchTasks.length} 个文件
                  </span>
                </label>
                <span className="hig-caption hig-tabular-nums">
                  共 {formatBytes(selectedTotalBytes)}
                </span>
              </div>
            )}

            {/* Overall progress bar (in active phase) */}
            {batchPhase === 'active' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                    {batchMode === 'zip'
                      ? batchSpeedBps > 0
                        ? `正在拉流并打包 (${batchCompletedCount}/${activeBatch.length}) · ${formatSpeed(batchSpeedBps)}`
                        : `正在拉流并打包 (${batchCompletedCount}/${activeBatch.length})…`
                      : batchSpeedBps > 0
                        ? `正在批量接收 (${batchCompletedCount}/${activeBatch.length}) · ${formatSpeed(batchSpeedBps)}`
                        : `正在批量接收 (${batchCompletedCount}/${activeBatch.length})…`}
                  </span>
                  <span className="hig-mono">{batchPct}%</span>
                </div>
                <div className="h-2 drop-progress-track">
                  <div className="h-full drop-progress-fill" style={{ width: `${batchPct}%` }} />
                </div>
                <div className="hig-caption hig-tabular-nums">
                  总进度 {formatBytes(batchTransferredBytes)} / {formatBytes(batchTotalBytes)}
                </div>
              </div>
            )}

            {/* File list */}
            <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5">
              {(batchPhase === 'select' ? waitingBatchTasks : activeBatch).map((task) => {
                const checked = !deselectedIds.has(task.id);
                const pct =
                  task.totalBytes > 0
                    ? Math.min(100, Math.round((task.bytesTransferred / task.totalBytes) * 100))
                    : 0;

                if (batchPhase === 'select') {
                  return (
                    <label
                      key={task.id}
                      className="hig-card-subtle flex items-center justify-between gap-2.5 cursor-pointer select-none py-2.5 px-3"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleBatchFile(task.id)}
                          className="hig-checkbox shrink-0"
                        />
                        <span className="hig-body text-text-primary truncate font-medium">
                          {task.offer.fileName}
                        </span>
                      </span>
                      <span className="hig-caption hig-tabular-nums shrink-0">
                        {formatBytes(task.offer.fileSize)}
                      </span>
                    </label>
                  );
                }

                return (
                  <div
                    key={task.id}
                    className="hig-card-subtle flex items-center justify-between gap-2.5 py-2.5 px-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="hig-body text-text-primary truncate font-medium">
                        {task.offer.fileName}
                      </div>
                      <div className="hig-caption hig-tabular-nums mt-0.5">
                        {formatBytes(task.offer.fileSize)}
                        {task.reason ? ` · ${task.reason}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {task.status === 'waiting_accept' || task.status === 'waiting_upload' ? (
                        <span className="hig-badge whitespace-nowrap">等待中</span>
                      ) : task.status === 'streaming' ? (
                        <span className="hig-badge hig-tabular-nums whitespace-nowrap" data-variant="accent">
                          {pct}%
                        </span>
                      ) : task.status === 'completed' ? (
                        <>
                          {batchMode === 'sequential' && task.savedBlobUrl && (
                            <a
                              href={task.savedBlobUrl}
                              download={task.offer.fileName}
                              rel="noopener noreferrer"
                              className="hig-btn"
                              data-variant="secondary"
                              data-size="sm"
                            >
                              保存
                            </a>
                          )}
                          <CheckCircle2 className="w-4 h-4 text-success-text shrink-0" />
                        </>
                      ) : (
                        <XCircle className="w-4 h-4 text-destructive-text shrink-0" />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {batchPhase === 'select' && zipExceedsLimit && (
              <div className="hig-caption text-warning-text">
                所选总大小超过内存打包安全上限（{formatBytes(zipMaxBytes)}），已禁用 ZIP 打包，请直接点击「接收所选文件」逐个保存原文件。
              </div>
            )}

            {batchPhase === 'done' && (
              <div
                className="hig-banner"
                data-variant={
                  batchZipError || (batchMode === 'zip' && !batchZip) || batchCompletedCount === 0
                    ? 'destructive'
                    : 'success'
                }
              >
                <span
                  className={`inline-flex items-center gap-2 hig-caption font-medium ${
                    batchZipError || (batchMode === 'zip' && !batchZip) || batchCompletedCount === 0
                      ? 'text-destructive-text'
                      : 'text-success-text'
                  }`}
                >
                  {batchZipError || (batchMode === 'zip' && !batchZip) || batchCompletedCount === 0 ? (
                    <XCircle className="w-4 h-4 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  )}
                  {batchZipError
                    ? `ZIP 打包失败：${batchZipError}`
                    : batchMode === 'zip' && !batchZip
                      ? '批量 ZIP 打包未能生成文件，请重试或改用逐个接收原文件'
                      : batchZip
                        ? `已将 ${batchZip.count} 个文件打包为 ${batchZip.fileName} 并触发保存${
                            batchFailedCount > 0 ? `（另有 ${batchFailedCount} 个失败）` : ''
                          }；若浏览器未自动下载，请点击下方「重新保存 ZIP」`
                        : batchCompletedCount > 0
                          ? `已完成 ${batchCompletedCount} 个文件直通保存${
                              batchFailedCount > 0 ? `（${batchFailedCount} 个失败）` : ''
                            }；若个别文件被拦截，可点击对应行右侧「保存」`
                          : '批量直通接收未完成，请重试'}
                </span>
              </div>
            )}
          </div>
        )}
      </HigDialog>

      {/* 3. Directed Text Modal (Single or Multi-target) */}
      <HigDialog
        open={textTargetPeers.length > 0}
        title={textModalTitle}
        subtitle={textModalSubtitle}
        size="sm"
        closeOnBackdrop={false}
        initialFocusRef={peerTextRef}
        onClose={handleCloseTextDialog}
        footer={
          <>
            <button
              type="button"
              aria-busy={sendingPeerText ? 'true' : undefined}
              onClick={() => void handlePeerTextSubmit()}
              className="hig-btn"
              data-variant="primary"
              data-size="md"
            >
              <Send className="w-4 h-4" />
              发送文本
            </button>
            <button
              type="button"
              disabled={sendingPeerText}
              onClick={handleCloseTextDialog}
              className="hig-btn"
              data-variant="secondary"
              data-size="md"
            >
              取消
            </button>
          </>
        }
      >
        <form onSubmit={handlePeerTextSubmit} noValidate>
          <div className="hig-field mb-0">
            <label htmlFor="peerTextInput" className="hig-label">
              文本内容
              <span className="hig-required" aria-hidden="true">
                *
              </span>
            </label>
            <textarea
              ref={peerTextRef}
              id="peerTextInput"
              rows={4}
              value={peerText}
              onChange={(e) => {
                setPeerText(e.target.value);
                if (peerTextError) setPeerTextError(validatePeerText(e.target.value));
              }}
              onBlur={() => {
                if (peerText.length > 0) setPeerTextError(validatePeerText(peerText));
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  void handlePeerTextSubmit();
                }
              }}
              aria-invalid={peerTextError ? 'true' : undefined}
              placeholder="输入要定向发送给所选设备的文字、链接或代码…"
              className="hig-textarea"
            />
            <div className="hig-field-msg" data-error={peerTextError ? 'true' : undefined}>
              {peerTextError || PEER_TEXT_HINT}
            </div>
          </div>
        </form>
      </HigDialog>

      {/* 4. Pickup Code Lookup Result Modal */}
      <HigDialog
        open={Boolean(pickupItem)}
        title={pickupItem ? `取件码 #${pickupItem.code}` : '取件详情'}
        subtitle={pickupItem ? `来自 ${pickupItem.senderName}` : undefined}
        size="sm"
        closeOnBackdrop={true}
        onClose={onClosePickup}
        footer={
          pickupItem ? (
            <>
              {pickupItem.kind === 'file' ? (
                <a
                  href={pickupItem.downloadUrl}
                  download={pickupItem.name}
                  rel="noopener noreferrer"
                  onClick={onClosePickup}
                  className="hig-btn"
                  data-variant="primary"
                  data-size="md"
                >
                  <Download className="w-4 h-4" />
                  下载文件
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void onCopyText(pickupItem.textContent).then((ok) => {
                      if (ok) onClosePickup();
                    });
                  }}
                  className="hig-btn"
                  data-variant="primary"
                  data-size="md"
                >
                  <Copy className="w-4 h-4" />
                  复制文本
                </button>
              )}
              <button
                type="button"
                onClick={onClosePickup}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                关闭窗口
              </button>
            </>
          ) : undefined
        }
      >
        {pickupItem &&
          (pickupItem.kind === 'file' ? (
            <div className="hig-card-subtle space-y-1.5">
              <div className="hig-card-title break-all">{pickupItem.name}</div>
              <div className="hig-caption hig-tabular-nums">
                文件大小：{formatBytes(pickupItem.size)}
              </div>
            </div>
          ) : (
            <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words font-sans hig-body text-text-primary hig-card-subtle m-0">
              {pickupItem.textContent}
            </pre>
          ))}
      </HigDialog>

      {/* 5. Private Pickup Code Receipt Modal */}
      <HigDialog
        open={Boolean(createdPrivateItem)}
        title="私密取件码已生成"
        subtitle="大厅其他设备不可见，对方输入取件码或扫码即可领取"
        size="sm"
        closeOnBackdrop={true}
        onClose={onCloseCreatedPrivate}
        footer={
          createdPrivateItem ? (
            <>
              <button
                type="button"
                onClick={() => {
                  void onCopyCode(createdPrivateItem.code).then((ok) => {
                    if (ok) {
                      setCopiedPrivateCode(true);
                      window.setTimeout(() => setCopiedPrivateCode(false), 1600);
                    }
                  });
                }}
                className="hig-btn"
                data-variant="primary"
                data-size="md"
              >
                {copiedPrivateCode ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                {copiedPrivateCode ? '已复制取件码' : '复制取件码'}
              </button>
              {createdPrivateItem.kind === 'file' && (
                <button
                  type="button"
                  onClick={() => {
                    const target = createdPrivateItem;
                    onCloseCreatedPrivate();
                    onShowPrivateItemQr(target);
                  }}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  <QrCode className="w-4 h-4" />
                  扫码下载
                </button>
              )}
              <button
                type="button"
                onClick={onCloseCreatedPrivate}
                className="hig-btn"
                data-variant="ghost"
                data-size="md"
              >
                关闭窗口
              </button>
            </>
          ) : undefined
        }
      >
        {createdPrivateItem && (
          <div className="space-y-3">
            <div className="hig-card-subtle py-4 px-3 text-center">
              <div className="hig-caption">专属取件码</div>
              <div className="hig-mono text-2xl font-bold tracking-[0.25em] text-accent-text mt-1 select-all">
                {createdPrivateItem.code}
              </div>
            </div>
            <div className="hig-card-subtle space-y-1">
              <div className="hig-card-title break-all">
                {createdPrivateItem.kind === 'file' ? createdPrivateItem.name : '私密文本片段'}
              </div>
              <div className="hig-caption hig-tabular-nums">
                {createdPrivateItem.kind === 'file'
                  ? `文件大小：${formatBytes(createdPrivateItem.size)}${
                      createdPrivateItem.maxDownloads > 0
                        ? ` · 限下载 ${createdPrivateItem.maxDownloads} 次后销毁`
                        : ''
                    }`
                  : '纯内存暂存，到期自动清理'}
              </div>
            </div>
          </div>
        )}
      </HigDialog>

      {/* Floating Progress Dock (Multi-stream Outgoing Pipes + Temp Uploads) */}
      {(outgoingPipes.length > 0 || uploadTasks.length > 0) && (
        <div
          className={`fixed right-4 z-40 w-[calc(100vw-2rem)] max-w-sm max-h-[60vh] overflow-y-auto space-y-2.5 pr-0.5 ${
            hasFloatingBatchBar
              ? 'bottom-[132px] sm:bottom-4'
              : 'bottom-[max(1rem,env(safe-area-inset-bottom))]'
          }`}
        >
          {outgoingPipes.map((pipeTask) => (
            <div key={pipeTask.id} className="drop-floating-dock hig-glass p-4 animate-float-in">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1 hig-caption text-accent-text font-medium">
                    <Zap className="w-3.5 h-3.5 shrink-0" />
                    <span>零落盘直通 → {pipeTask.offer.targetPeerName}</span>
                  </div>
                  <div className="hig-card-title truncate mt-0.5">{pipeTask.offer.fileName}</div>
                </div>
                {(pipeTask.status === 'completed' ||
                  pipeTask.status === 'rejected' ||
                  pipeTask.status === 'cancelled' ||
                  pipeTask.status === 'failed') && (
                  <button
                    type="button"
                    onClick={() => onDismissOutgoing(pipeTask.id)}
                    className="hig-btn hig-btn-icon shrink-0"
                    data-variant="ghost"
                    data-size="sm"
                    aria-label="关闭进度卡片"
                    data-tooltip="关闭进度卡片"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {(pipeTask.status === 'waiting_accept' ||
                pipeTask.status === 'waiting_upload' ||
                pipeTask.status === 'streaming') && (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                      {pipeTask.status === 'waiting_accept'
                        ? '等待对方确认接收…'
                        : `推流中 ${formatSpeed(pipeTask.speedBps)}`}
                    </span>
                    <span className="hig-mono">
                      {pipeTask.totalBytes > 0
                        ? `${Math.min(100, Math.round((pipeTask.bytesTransferred / pipeTask.totalBytes) * 100))}%`
                        : '0%'}
                    </span>
                  </div>
                  <div className="h-1.5 drop-progress-track">
                    <div
                      className="h-full drop-progress-fill"
                      style={{
                        width: `${
                          pipeTask.totalBytes > 0
                            ? Math.min(100, (pipeTask.bytesTransferred / pipeTask.totalBytes) * 100)
                            : 10
                        }%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between hig-caption hig-tabular-nums">
                    <span>
                      {formatBytes(pipeTask.bytesTransferred)} / {formatBytes(pipeTask.totalBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCancelPipe(pipeTask)}
                      className="hig-btn text-destructive-text"
                      data-variant="ghost"
                      data-size="sm"
                    >
                      取消传输
                    </button>
                  </div>
                </div>
              )}

              {pipeTask.status === 'completed' && (
                <div className="mt-2.5 hig-caption text-success-text inline-flex items-center gap-1.5 font-medium hig-tabular-nums">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    对方已完整接收（共 {formatBytes(pipeTask.bytesTransferred || pipeTask.totalBytes)} ·
                    服务器不存盘）
                  </span>
                </div>
              )}

              {(pipeTask.status === 'rejected' ||
                pipeTask.status === 'cancelled' ||
                pipeTask.status === 'failed') && (
                <div className="mt-2.5 hig-caption text-destructive-text inline-flex items-center gap-1.5 font-medium">
                  <XCircle className="w-4 h-4 shrink-0" />
                  {pipeTask.reason || '直通传输未完成'}
                </div>
              )}
            </div>
          ))}

          {uploadTasks.map((task) => {
            const pct =
              task.total > 0 ? Math.min(100, Math.round((task.loaded / task.total) * 100)) : 0;
            return (
              <div key={task.id} className="drop-floating-dock hig-glass p-3.5 animate-float-in">
                <div className="flex items-center justify-between gap-2">
                  <span className="hig-card-title truncate">{task.fileName}</span>
                  <button
                    type="button"
                    onClick={task.abort}
                    className="hig-btn text-destructive-text shrink-0"
                    data-variant="ghost"
                    data-size="sm"
                  >
                    取消上传
                  </button>
                </div>
                <div className="mt-2 h-1.5 drop-progress-track">
                  <div className="h-full drop-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="mt-1.5 flex items-center justify-between hig-caption hig-tabular-nums">
                  <span>
                    {task.targetName ? `定向 → ${task.targetName}` : '上传至房间暂存'} ·{' '}
                    {formatSpeed(task.speedBps)}
                  </span>
                  <span className="hig-mono">{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
