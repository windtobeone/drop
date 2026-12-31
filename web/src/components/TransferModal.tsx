import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Send,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { PeerInfo, PipeOffer, TempItem } from '../types/api';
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
  deleteTarget: TempItem | null;
  deletingItem: boolean;
  onAcceptPipe: (task: ActivePipeTask) => void;
  onRejectPipe: (task: ActivePipeTask) => void;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissIncoming: (pipeId: string) => void;
  onDismissOutgoing: (pipeId: string) => void;
  onCloseTextModal: () => void;
  onSubmitPeersText: (peers: PeerInfo[], content: string) => Promise<void>;
  onClosePickup: () => void;
  onCopyText: (content: string) => void;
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
  deleteTarget,
  deletingItem,
  onAcceptPipe,
  onRejectPipe,
  onCancelPipe,
  onDismissIncoming,
  onDismissOutgoing,
  onCloseTextModal,
  onSubmitPeersText,
  onClosePickup,
  onCopyText,
  onCancelDelete,
  onConfirmDelete,
}) => {
  const [peerText, setPeerText] = useState('');
  const [peerTextError, setPeerTextError] = useState('');
  const [sendingPeerText, setSendingPeerText] = useState(false);

  const peerTextRef = useRef<HTMLTextAreaElement | null>(null);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);

  const activeIncoming = incomingOffers[0] || null;
  const queuedIncomingCount = Math.max(0, incomingOffers.length - 1);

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
    } finally {
      setSendingPeerText(false);
    }
  };

  const incomingCanDismiss = Boolean(
    activeIncoming &&
      activeIncoming.status !== 'waiting_accept' &&
      activeIncoming.status !== 'waiting_upload' &&
      activeIncoming.status !== 'streaming'
  );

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

      {/* 2. Incoming Zero-Disk Pipe Offer Modal (Queued safely) */}
      <HigDialog
        open={Boolean(activeIncoming)}
        title="收到零落盘直通文件"
        subtitle={
          activeIncoming
            ? queuedIncomingCount > 0
              ? `来自 ${activeIncoming.offer.senderName}（队列中还有 ${queuedIncomingCount} 项待处理）`
              : `来自 ${activeIncoming.offer.senderName}`
            : undefined
        }
        size="sm"
        closeOnBackdrop={false}
        closeOnEsc={incomingCanDismiss}
        showCloseButton={incomingCanDismiss}
        onClose={() => {
          if (activeIncoming) onDismissIncoming(activeIncoming.id);
        }}
        footer={
          activeIncoming ? (
            activeIncoming.status === 'waiting_accept' ? (
              <>
                <button
                  type="button"
                  onClick={() => onAcceptPipe(activeIncoming)}
                  className="hig-btn"
                  data-variant="primary"
                  data-size="md"
                >
                  <Download className="w-4 h-4" />
                  接收文件
                </button>
                <button
                  type="button"
                  onClick={() => onRejectPipe(activeIncoming)}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  拒绝传输
                </button>
              </>
            ) : activeIncoming.status === 'waiting_upload' ||
              activeIncoming.status === 'streaming' ? (
              <button
                type="button"
                onClick={() => onCancelPipe(activeIncoming)}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                取消传输
              </button>
            ) : (
              <>
                {activeIncoming.status === 'completed' && activeIncoming.savedBlobUrl && (
                  <a
                    href={activeIncoming.savedBlobUrl}
                    download={activeIncoming.offer.fileName}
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
                  onClick={() => onDismissIncoming(activeIncoming.id)}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  {queuedIncomingCount > 0 ? '处理下一项' : '关闭窗口'}
                </button>
              </>
            )
          ) : undefined
        }
      >
        {activeIncoming && (
          <div className="space-y-4">
            <div className="hig-card-subtle">
              <div className="flex items-start justify-between gap-2">
                <div className="hig-card-title break-all">{activeIncoming.offer.fileName}</div>
                <span className="hig-badge shrink-0" data-variant="accent">
                  零落盘直通
                </span>
              </div>
              <div className="hig-caption hig-tabular-nums mt-1.5">
                文件大小：{formatBytes(activeIncoming.offer.fileSize)} · 经内存流实时透传，不写入服务器磁盘
              </div>
            </div>

            {(activeIncoming.status === 'waiting_upload' ||
              activeIncoming.status === 'streaming') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                    {activeIncoming.status === 'waiting_upload'
                      ? '正在等待发送端开始推流…'
                      : activeIncoming.speedBps > 0
                        ? `正在直通接收 ${formatSpeed(activeIncoming.speedBps)}`
                        : '正在高速直通接收…'}
                  </span>
                  <span className="hig-mono">
                    {activeIncoming.totalBytes > 0
                      ? `${Math.min(100, Math.round((activeIncoming.bytesTransferred / activeIncoming.totalBytes) * 100))}%`
                      : formatBytes(activeIncoming.bytesTransferred)}
                  </span>
                </div>
                <div className="h-2 drop-progress-track">
                  <div
                    className="h-full drop-progress-fill"
                    style={{
                      width: `${
                        activeIncoming.totalBytes > 0
                          ? Math.min(
                              100,
                              (activeIncoming.bytesTransferred / activeIncoming.totalBytes) * 100
                            )
                          : 15
                      }%`,
                    }}
                  />
                </div>
                <div className="hig-caption hig-tabular-nums">
                  已接收 {formatBytes(activeIncoming.bytesTransferred)} /{' '}
                  {formatBytes(activeIncoming.totalBytes)}
                </div>
              </div>
            )}

            {activeIncoming.status === 'completed' && (
              <div className="hig-banner" data-variant="success">
                <span className="inline-flex items-center gap-2 hig-caption text-success-text font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {activeIncoming.savedBlobUrl
                    ? '直通接收已完成，已触发保存；若浏览器未自动下载，请点击下方「重新保存文件」'
                    : '直通接收已完成，浏览器已将文件保存至本地'}
                </span>
              </div>
            )}

            {(activeIncoming.status === 'cancelled' || activeIncoming.status === 'failed') && (
              <div className="hig-banner" data-variant="destructive">
                <span className="inline-flex items-center gap-2 hig-caption text-destructive-text font-medium">
                  <XCircle className="w-4 h-4 shrink-0" />
                  {activeIncoming.reason || '直通传输已中断'}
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
                    onCopyText(pickupItem.textContent);
                    onClosePickup();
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

      {/* Floating Progress Dock (Multi-stream Outgoing Pipes + Temp Uploads) */}
      {(outgoingPipes.length > 0 || uploadTasks.length > 0) && (
        <div className="fixed bottom-4 right-4 z-40 w-[calc(100vw-2rem)] max-w-sm max-h-[60vh] overflow-y-auto space-y-2.5 pr-0.5">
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
                <div className="mt-2.5 hig-caption text-success-text inline-flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4" />
                  对方已完整接收（0 字节落盘）
                </div>
              )}

              {(pipeTask.status === 'rejected' ||
                pipeTask.status === 'cancelled' ||
                pipeTask.status === 'failed') && (
                <div className="mt-2.5 hig-caption text-destructive-text inline-flex items-center gap-1.5 font-medium">
                  <XCircle className="w-4 h-4" />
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
