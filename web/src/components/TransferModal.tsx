import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, QrCode, Send } from 'lucide-react';
import type { PeerInfo, TempItem } from '../types/api';
import type { ActivePipeTask, BatchZipResult, TempUploadTask } from '../types/transfer';
import { formatBytes } from '../lib/format';
import { HigDialog } from './HigDialog';
import { IncomingPipeDialog } from './IncomingPipeDialog';
import { BatchPipeDialog } from './BatchPipeDialog';
import { TransferDock } from './TransferDock';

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
  onClearFinishedOutgoing: () => void;
  onDockHoverChange: (hovered: boolean) => void;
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
  onClearFinishedOutgoing,
  onDockHoverChange,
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

  const peerTextRef = useRef<HTMLTextAreaElement | null>(null);
  const cancelDeleteBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setCopiedPrivateCode(false);
  }, [createdPrivateItem?.id]);

  // Pin activeBatch to accepted snapshot so late offers from the same sender queue separately.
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
      <IncomingPipeDialog
        task={activeSingle}
        otherSendersCount={otherSendersCount}
        onAcceptPipe={onAcceptPipe}
        onRejectPipe={onRejectPipe}
        onCancelPipe={onCancelPipe}
        onDismissIncoming={onDismissIncoming}
      />

      {/* 2B. Incoming Multi-File Batch Zero-Disk Pipe Modal */}
      <BatchPipeDialog
        open={isBatchView}
        activeBatch={activeBatch}
        primarySenderId={primarySenderId}
        otherSendersCount={otherSendersCount}
        isMobileDevice={isMobileDevice}
        batchMode={batchMode}
        batchZip={batchZip}
        batchZipError={batchZipError}
        onAcceptBatch={onAcceptBatch}
        onRejectBatch={onRejectBatch}
        onCancelBatch={onCancelBatch}
        onDismissBatch={onDismissBatch}
      />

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
                {copiedPrivateCode ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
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

      {/* 6. Floating Progress Dock */}
      <TransferDock
        outgoingPipes={outgoingPipes}
        uploadTasks={uploadTasks}
        hasFloatingBatchBar={hasFloatingBatchBar}
        onCancelPipe={onCancelPipe}
        onDismissOutgoing={onDismissOutgoing}
        onClearFinishedOutgoing={onClearFinishedOutgoing}
        onDockHoverChange={onDockHoverChange}
      />
    </>
  );
};
