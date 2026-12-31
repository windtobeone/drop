import React, { useEffect, useState } from 'react';
import { Archive, CheckCircle2, Download, Loader2, XCircle } from 'lucide-react';
import type { ActivePipeTask, BatchZipResult } from '../types/transfer';
import { DESKTOP_ZIP_MAX_BYTES, MOBILE_ZIP_MAX_BYTES } from '../lib/zip';
import { formatBytes, formatSpeed } from '../lib/format';
import { HigDialog } from './HigDialog';

interface BatchPipeDialogProps {
  open: boolean;
  activeBatch: ActivePipeTask[];
  primarySenderId: string;
  otherSendersCount: number;
  isMobileDevice: boolean;
  batchMode: 'zip' | 'sequential' | null;
  batchZip: BatchZipResult | null;
  batchZipError: string | null;
  onAcceptBatch: (
    selected: ActivePipeTask[],
    rejected: ActivePipeTask[],
    mode: 'zip' | 'sequential'
  ) => void;
  onRejectBatch: (tasks: ActivePipeTask[]) => void;
  onCancelBatch: (tasks: ActivePipeTask[]) => void;
  onDismissBatch: (taskIds: string[]) => void;
}

function getBatchDoneMessage(
  batchMode: 'zip' | 'sequential' | null,
  batchZip: BatchZipResult | null,
  batchZipError: string | null,
  completedCount: number,
  failedCount: number
): { isError: boolean; text: string } {
  if (batchZipError) {
    return { isError: true, text: `ZIP 打包失败：${batchZipError}` };
  }
  if (batchMode === 'zip' && !batchZip) {
    return {
      isError: true,
      text: '批量 ZIP 打包未能生成文件，请重试或改用逐个接收原文件',
    };
  }
  if (batchZip) {
    const failedSuffix = failedCount > 0 ? `（另有 ${failedCount} 个失败）` : '';
    return {
      isError: false,
      text: `已将 ${batchZip.count} 个文件打包为 ${batchZip.fileName} 并触发保存${failedSuffix}；若浏览器未自动下载，请点击下方「重新保存 ZIP」`,
    };
  }
  if (completedCount > 0) {
    const failedSuffix = failedCount > 0 ? `（${failedCount} 个失败）` : '';
    return {
      isError: false,
      text: `已完成 ${completedCount} 个文件直通保存${failedSuffix}；若个别文件被拦截，可点击对应行右侧「保存」`,
    };
  }
  return { isError: true, text: '批量直通接收未完成，请重试' };
}

export const BatchPipeDialog: React.FC<BatchPipeDialogProps> = ({
  open,
  activeBatch,
  primarySenderId,
  otherSendersCount,
  isMobileDevice,
  batchMode,
  batchZip,
  batchZipError,
  onAcceptBatch,
  onRejectBatch,
  onCancelBatch,
  onDismissBatch,
}) => {
  const [deselectedIds, setDeselectedIds] = useState<Set<string>>(() => new Set());
  const isEmpty = activeBatch.length === 0;

  useEffect(() => {
    setDeselectedIds(new Set());
  }, [primarySenderId, isEmpty]);

  const waitingTasks = activeBatch.filter((t) => t.status === 'waiting_accept');
  const streamingTasks = activeBatch.filter(
    (t) => t.status === 'waiting_upload' || t.status === 'streaming'
  );
  const phase: 'select' | 'active' | 'done' =
    batchMode === null && streamingTasks.length === 0 && waitingTasks.length > 0
      ? 'select'
      : streamingTasks.length > 0 || (batchMode !== null && waitingTasks.length > 0)
        ? 'active'
        : 'done';

  const selectedTasks = waitingTasks.filter((t) => !deselectedIds.has(t.id));
  const unselectedTasks = waitingTasks.filter((t) => deselectedIds.has(t.id));
  const allSelected = waitingTasks.length > 0 && selectedTasks.length === waitingTasks.length;
  const selectedTotalBytes = selectedTasks.reduce((sum, t) => sum + t.offer.fileSize, 0);
  const zipMaxBytes = isMobileDevice ? MOBILE_ZIP_MAX_BYTES : DESKTOP_ZIP_MAX_BYTES;
  const zipExceedsLimit = selectedTotalBytes > zipMaxBytes;

  const totalBytes = activeBatch.reduce((sum, t) => sum + t.totalBytes, 0);
  const transferredBytes = activeBatch.reduce(
    (sum, t) => sum + (t.status === 'completed' ? t.totalBytes : t.bytesTransferred),
    0
  );
  const speedBps = activeBatch.reduce(
    (sum, t) => sum + (t.status === 'streaming' ? t.speedBps : 0),
    0
  );
  const completedCount = activeBatch.filter((t) => t.status === 'completed').length;
  const failedCount = activeBatch.filter(
    (t) => t.status === 'failed' || t.status === 'cancelled'
  ).length;
  const overallPct =
    totalBytes > 0
      ? Math.min(100, Math.round((transferredBytes / totalBytes) * 100))
      : completedCount > 0 && activeBatch.length > 0
        ? Math.round((completedCount / activeBatch.length) * 100)
        : 0;

  const canDismiss = open && phase === 'done';
  const doneSummary = getBatchDoneMessage(
    batchMode,
    batchZip,
    batchZipError,
    completedCount,
    failedCount
  );

  const toggleFile = (id: string) => {
    setDeselectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (allSelected) {
      setDeselectedIds(new Set(waitingTasks.map((t) => t.id)));
    } else {
      setDeselectedIds(new Set());
    }
  };

  const renderSelectFooter = () => {
    const zipFirst = isMobileDevice && !zipExceedsLimit;
    return (
      <>
        {zipFirst ? (
          <>
            <button
              type="button"
              disabled={selectedTasks.length === 0 || zipExceedsLimit}
              onClick={() => onAcceptBatch(selectedTasks, unselectedTasks, 'zip')}
              className="hig-btn"
              data-variant="primary"
              data-size="md"
            >
              <Archive className="w-4 h-4" />
              打包下载所选 ({selectedTasks.length})
            </button>
            <button
              type="button"
              disabled={selectedTasks.length === 0}
              onClick={() => onAcceptBatch(selectedTasks, unselectedTasks, 'sequential')}
              className="hig-btn"
              data-variant="secondary"
              data-size="md"
            >
              <Download className="w-4 h-4" />
              逐个接收原文件
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              disabled={selectedTasks.length === 0}
              onClick={() => onAcceptBatch(selectedTasks, unselectedTasks, 'sequential')}
              className="hig-btn"
              data-variant="primary"
              data-size="md"
            >
              <Download className="w-4 h-4" />
              接收所选文件 ({selectedTasks.length})
            </button>
            <button
              type="button"
              disabled={selectedTasks.length === 0 || zipExceedsLimit}
              onClick={() => onAcceptBatch(selectedTasks, unselectedTasks, 'zip')}
              className="hig-btn"
              data-variant="secondary"
              data-size="md"
            >
              <Archive className="w-4 h-4" />
              打包 ZIP 下载
            </button>
          </>
        )}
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
    );
  };

  const renderFooter = () => {
    if (!open) return undefined;
    if (phase === 'select') return renderSelectFooter();
    if (phase === 'active') {
      return (
        <button
          type="button"
          onClick={() => onCancelBatch(activeBatch)}
          className="hig-btn"
          data-variant="secondary"
          data-size="md"
        >
          取消全部传输
        </button>
      );
    }
    return (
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
    );
  };

  return (
    <HigDialog
      open={open}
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
      closeOnEsc={canDismiss}
      showCloseButton={canDismiss}
      onClose={() => {
        if (canDismiss) onDismissBatch(activeBatch.map((t) => t.id));
      }}
      footer={renderFooter()}
    >
      {open && (
        <div className="space-y-3">
          {phase === 'select' && (
            <div className="flex items-center justify-between gap-2 pb-1">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none hig-caption text-text-primary font-medium">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                  className="hig-checkbox"
                />
                <span>
                  已选 {selectedTasks.length} / {waitingTasks.length} 个文件
                </span>
              </label>
              <span className="hig-caption hig-tabular-nums">
                共 {formatBytes(selectedTotalBytes)}
              </span>
            </div>
          )}

          {phase === 'active' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                  {batchMode === 'zip'
                    ? speedBps > 0
                      ? `正在拉流并打包 (${completedCount}/${activeBatch.length}) · ${formatSpeed(speedBps)}`
                      : `正在拉流并打包 (${completedCount}/${activeBatch.length})…`
                    : speedBps > 0
                      ? `正在批量接收 (${completedCount}/${activeBatch.length}) · ${formatSpeed(speedBps)}`
                      : `正在批量接收 (${completedCount}/${activeBatch.length})…`}
                </span>
                <span className="hig-mono">{overallPct}%</span>
              </div>
              <div className="h-2 drop-progress-track">
                <div className="h-full drop-progress-fill" style={{ width: `${overallPct}%` }} />
              </div>
              <div className="hig-caption hig-tabular-nums">
                总进度 {formatBytes(transferredBytes)} / {formatBytes(totalBytes)}
              </div>
            </div>
          )}

          <div className="max-h-60 overflow-y-auto space-y-2 pr-0.5">
            {(phase === 'select' ? waitingTasks : activeBatch).map((task) => {
              const checked = !deselectedIds.has(task.id);
              const pct =
                task.totalBytes > 0
                  ? Math.min(100, Math.round((task.bytesTransferred / task.totalBytes) * 100))
                  : 0;

              if (phase === 'select') {
                return (
                  <label
                    key={task.id}
                    className="hig-card-subtle flex items-center justify-between gap-2.5 cursor-pointer select-none py-2.5 px-3"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleFile(task.id)}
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

          {phase === 'select' && zipExceedsLimit && (
            <div className="hig-caption text-warning-text">
              所选总大小超过内存打包安全上限（{formatBytes(zipMaxBytes)}），已禁用 ZIP 打包，请直接点击「接收所选文件」逐个保存原文件。
            </div>
          )}

          {phase === 'done' && (
            <div
              className="hig-banner"
              data-variant={doneSummary.isError ? 'destructive' : 'success'}
            >
              <span
                className={`inline-flex items-center gap-2 hig-caption font-medium ${
                  doneSummary.isError ? 'text-destructive-text' : 'text-success-text'
                }`}
              >
                {doneSummary.isError ? (
                  <XCircle className="w-4 h-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                )}
                {doneSummary.text}
              </span>
            </div>
          )}
        </div>
      )}
    </HigDialog>
  );
};
