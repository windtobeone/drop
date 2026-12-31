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
  incomingOffer: ActivePipeTask | null;
  outgoingPipe: ActivePipeTask | null;
  uploadTasks: TempUploadTask[];
  textTargetPeer: PeerInfo | null;
  pickupItem: TempItem | null;
  deleteTarget: TempItem | null;
  deletingItem: boolean;
  onAcceptPipe: (task: ActivePipeTask) => void;
  onRejectPipe: (task: ActivePipeTask) => void;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissPipe: (direction: 'incoming' | 'outgoing') => void;
  onCloseTextModal: () => void;
  onSubmitPeerText: (peer: PeerInfo, content: string) => Promise<void>;
  onClosePickup: () => void;
  onCopyText: (content: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (item: TempItem) => Promise<void>;
}

const PEER_TEXT_HINT = '仅对方与本机可见，纯内存暂存并在到期后自动清理';

export const TransferModal: React.FC<TransferModalProps> = ({
  incomingOffer,
  outgoingPipe,
  uploadTasks,
  textTargetPeer,
  pickupItem,
  deleteTarget,
  deletingItem,
  onAcceptPipe,
  onRejectPipe,
  onCancelPipe,
  onDismissPipe,
  onCloseTextModal,
  onSubmitPeerText,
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
    if (!textTargetPeer) return;
    const err = validatePeerText(peerText);
    if (err) {
      setPeerTextError(err);
      peerTextRef.current?.focus();
      return;
    }
    if (sendingPeerText) return;
    setSendingPeerText(true);
    try {
      await onSubmitPeerText(textTargetPeer, peerText);
      setPeerText('');
      setPeerTextError('');
      onCloseTextModal();
    } finally {
      setSendingPeerText(false);
    }
  };

  const incomingCanDismiss = Boolean(
    incomingOffer &&
      incomingOffer.status !== 'waiting_accept' &&
      incomingOffer.status !== 'waiting_upload' &&
      incomingOffer.status !== 'streaming'
  );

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

      {/* 2. Incoming Zero-Disk Pipe Offer Modal */}
      <HigDialog
        open={Boolean(incomingOffer)}
        title="收到零落盘直通文件"
        subtitle={incomingOffer ? `来自 ${incomingOffer.offer.senderName}` : undefined}
        size="sm"
        closeOnBackdrop={false}
        closeOnEsc={incomingCanDismiss}
        showCloseButton={incomingCanDismiss}
        onClose={() => onDismissPipe('incoming')}
        footer={
          incomingOffer ? (
            incomingOffer.status === 'waiting_accept' ? (
              <>
                <button
                  type="button"
                  onClick={() => onAcceptPipe(incomingOffer)}
                  className="hig-btn"
                  data-variant="primary"
                  data-size="md"
                >
                  <Download className="w-4 h-4" />
                  接收文件
                </button>
                <button
                  type="button"
                  onClick={() => onRejectPipe(incomingOffer)}
                  className="hig-btn"
                  data-variant="secondary"
                  data-size="md"
                >
                  拒绝传输
                </button>
              </>
            ) : incomingOffer.status === 'waiting_upload' || incomingOffer.status === 'streaming' ? (
              <button
                type="button"
                onClick={() => onCancelPipe(incomingOffer)}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                取消传输
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onDismissPipe('incoming')}
                className="hig-btn"
                data-variant="secondary"
                data-size="md"
              >
                关闭窗口
              </button>
            )
          ) : undefined
        }
      >
        {incomingOffer && (
          <div className="space-y-4">
            <div className="hig-card-subtle">
              <div className="flex items-start justify-between gap-2">
                <div className="hig-card-title break-all">{incomingOffer.offer.fileName}</div>
                <span className="hig-badge shrink-0" data-variant="accent">
                  零落盘直通
                </span>
              </div>
              <div className="hig-caption hig-tabular-nums mt-1.5">
                文件大小：{formatBytes(incomingOffer.offer.fileSize)} · 经内存流实时透传，不写入服务器磁盘
              </div>
            </div>

            {(incomingOffer.status === 'waiting_upload' || incomingOffer.status === 'streaming') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                    {incomingOffer.status === 'waiting_upload'
                      ? '正在等待发送端开始推流…'
                      : '正在高速直通接收…'}
                  </span>
                  <span className="hig-mono">
                    {incomingOffer.totalBytes > 0
                      ? `${Math.min(100, Math.round((incomingOffer.bytesTransferred / incomingOffer.totalBytes) * 100))}%`
                      : formatBytes(incomingOffer.bytesTransferred)}
                  </span>
                </div>
                <div className="h-2 drop-progress-track">
                  <div
                    className="h-full drop-progress-fill"
                    style={{
                      width: `${
                        incomingOffer.totalBytes > 0
                          ? Math.min(100, (incomingOffer.bytesTransferred / incomingOffer.totalBytes) * 100)
                          : 15
                      }%`,
                    }}
                  />
                </div>
                <div className="hig-caption hig-tabular-nums">
                  已接收 {formatBytes(incomingOffer.bytesTransferred)} / {formatBytes(incomingOffer.totalBytes)}
                </div>
              </div>
            )}

            {incomingOffer.status === 'completed' && (
              <div className="hig-banner" data-variant="success">
                <span className="inline-flex items-center gap-2 hig-caption text-success-text font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  直通接收已完成，浏览器已将文件保存至本地
                </span>
              </div>
            )}

            {(incomingOffer.status === 'cancelled' || incomingOffer.status === 'failed') && (
              <div className="hig-banner" data-variant="destructive">
                <span className="inline-flex items-center gap-2 hig-caption text-destructive-text font-medium">
                  <XCircle className="w-4 h-4 shrink-0" />
                  {incomingOffer.reason || '直通传输已中断'}
                </span>
              </div>
            )}
          </div>
        )}
      </HigDialog>

      {/* 3. Directed Text Modal (Left-aligned Primary + Secondary, Zero-CLS 20px slot) */}
      <HigDialog
        open={Boolean(textTargetPeer)}
        title={textTargetPeer ? `定向发送文本给 ${textTargetPeer.displayName}` : '定向发送文本'}
        subtitle="内容仅收发双方可见，不向房间其他设备公开"
        size="sm"
        closeOnBackdrop={false}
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
              placeholder="输入要定向发送给对方的文字、链接或代码…"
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

      {/* Floating Progress Dock (Outgoing Pipe + Temp Uploads) */}
      {(outgoingPipe || uploadTasks.length > 0) && (
        <div className="fixed bottom-4 right-4 z-40 w-[calc(100vw-2rem)] max-w-sm space-y-2.5">
          {outgoingPipe && (
            <div className="drop-floating-dock hig-glass p-4 animate-float-in">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1 hig-caption text-accent-text font-medium">
                    <Zap className="w-3.5 h-3.5 shrink-0" />
                    <span>零落盘直通 → {outgoingPipe.offer.targetPeerName}</span>
                  </div>
                  <div className="hig-card-title truncate mt-0.5">
                    {outgoingPipe.offer.fileName}
                  </div>
                </div>
                {(outgoingPipe.status === 'completed' ||
                  outgoingPipe.status === 'rejected' ||
                  outgoingPipe.status === 'cancelled' ||
                  outgoingPipe.status === 'failed') && (
                  <button
                    type="button"
                    onClick={() => onDismissPipe('outgoing')}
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

              {(outgoingPipe.status === 'waiting_accept' ||
                outgoingPipe.status === 'waiting_upload' ||
                outgoingPipe.status === 'streaming') && (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                      {outgoingPipe.status === 'waiting_accept'
                        ? '等待对方确认接收…'
                        : `推流中 ${formatSpeed(outgoingPipe.speedBps)}`}
                    </span>
                    <span className="hig-mono">
                      {outgoingPipe.totalBytes > 0
                        ? `${Math.min(100, Math.round((outgoingPipe.bytesTransferred / outgoingPipe.totalBytes) * 100))}%`
                        : '0%'}
                    </span>
                  </div>
                  <div className="h-1.5 drop-progress-track">
                    <div
                      className="h-full drop-progress-fill"
                      style={{
                        width: `${
                          outgoingPipe.totalBytes > 0
                            ? Math.min(100, (outgoingPipe.bytesTransferred / outgoingPipe.totalBytes) * 100)
                            : 10
                        }%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between hig-caption hig-tabular-nums">
                    <span>
                      {formatBytes(outgoingPipe.bytesTransferred)} / {formatBytes(outgoingPipe.totalBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCancelPipe(outgoingPipe)}
                      className="hig-btn text-destructive-text"
                      data-variant="ghost"
                      data-size="sm"
                    >
                      取消传输
                    </button>
                  </div>
                </div>
              )}

              {outgoingPipe.status === 'completed' && (
                <div className="mt-2.5 hig-caption text-success-text inline-flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4" />
                  对方已完整接收（0 字节落盘）
                </div>
              )}

              {(outgoingPipe.status === 'rejected' ||
                outgoingPipe.status === 'cancelled' ||
                outgoingPipe.status === 'failed') && (
                <div className="mt-2.5 hig-caption text-destructive-text inline-flex items-center gap-1.5 font-medium">
                  <XCircle className="w-4 h-4" />
                  {outgoingPipe.reason || '直通传输未完成'}
                </div>
              )}
            </div>
          )}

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
