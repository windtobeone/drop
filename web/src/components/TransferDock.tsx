import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Loader2,
  UploadCloud,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { ActivePipeTask, TempUploadTask } from '../types/transfer';
import { formatBytes, formatSpeed } from '../lib/format';

interface TransferDockProps {
  outgoingPipes: ActivePipeTask[];
  uploadTasks: TempUploadTask[];
  hasFloatingBatchBar: boolean;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissOutgoing: (pipeId: string) => void;
  onClearFinishedOutgoing: () => void;
  onDockHoverChange: (hovered: boolean) => void;
}

function isTerminalPipeStatus(status: ActivePipeTask['status']): boolean {
  return (
    status === 'completed' ||
    status === 'rejected' ||
    status === 'cancelled' ||
    status === 'failed'
  );
}

export const TransferDock: React.FC<TransferDockProps> = ({
  outgoingPipes,
  uploadTasks,
  hasFloatingBatchBar,
  onCancelPipe,
  onDismissOutgoing,
  onClearFinishedOutgoing,
  onDockHoverChange,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const totalCount = outgoingPipes.length + uploadTasks.length;

  useEffect(() => {
    if (totalCount === 0) {
      setCollapsed(false);
    }
  }, [totalCount]);

  if (totalCount === 0) {
    return null;
  }

  const positionClass = hasFloatingBatchBar
    ? 'bottom-[132px] sm:bottom-4'
    : 'bottom-[max(1rem,env(safe-area-inset-bottom))]';

  // Single task: compact single card (clean and unobstructed)
  if (totalCount === 1) {
    const singlePipe = outgoingPipes[0];
    const singleUpload = uploadTasks[0];

    return (
      <div
        onMouseEnter={() => onDockHoverChange(true)}
        onMouseLeave={() => onDockHoverChange(false)}
        className={`fixed right-4 z-40 w-[calc(100vw-2rem)] max-w-sm ${positionClass}`}
      >
        {singlePipe && (
          <div className="drop-floating-dock hig-glass p-3.5 animate-float-in">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1 hig-caption text-accent-text font-medium">
                  <Zap className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">零落盘直通 → {singlePipe.offer.targetPeerName}</span>
                </div>
                <div className="hig-card-title truncate mt-0.5">{singlePipe.offer.fileName}</div>
              </div>
              {isTerminalPipeStatus(singlePipe.status) && (
                <button
                  type="button"
                  onClick={() => onDismissOutgoing(singlePipe.id)}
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

            {!isTerminalPipeStatus(singlePipe.status) && (
              <div className="mt-2.5 space-y-1.5">
                <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                    {singlePipe.status === 'waiting_accept'
                      ? '等待对方确认接收…'
                      : `推流中 ${formatSpeed(singlePipe.speedBps)}`}
                  </span>
                  <span className="hig-mono">
                    {singlePipe.totalBytes > 0
                      ? `${Math.min(100, Math.round((singlePipe.bytesTransferred / singlePipe.totalBytes) * 100))}%`
                      : '0%'}
                  </span>
                </div>
                <div className="h-1.5 drop-progress-track">
                  <div
                    className="h-full drop-progress-fill"
                    style={{
                      width: `${
                        singlePipe.totalBytes > 0
                          ? Math.min(100, (singlePipe.bytesTransferred / singlePipe.totalBytes) * 100)
                          : 10
                      }%`,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between hig-caption hig-tabular-nums">
                  <span>
                    {formatBytes(singlePipe.bytesTransferred)} / {formatBytes(singlePipe.totalBytes)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onCancelPipe(singlePipe)}
                    className="hig-btn text-destructive-text"
                    data-variant="ghost"
                    data-size="sm"
                  >
                    取消传输
                  </button>
                </div>
              </div>
            )}

            {singlePipe.status === 'completed' && (
              <div className="mt-2 hig-caption text-success-text inline-flex items-center gap-1.5 font-medium hig-tabular-nums">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  对方已完整接收（共 {formatBytes(singlePipe.bytesTransferred || singlePipe.totalBytes)} ·
                  服务器不存盘）
                </span>
              </div>
            )}

            {(singlePipe.status === 'rejected' ||
              singlePipe.status === 'cancelled' ||
              singlePipe.status === 'failed') && (
              <div className="mt-2 hig-caption text-destructive-text inline-flex items-center gap-1.5 font-medium">
                <XCircle className="w-4 h-4 shrink-0" />
                <span>{singlePipe.reason || '直通传输未完成'}</span>
              </div>
            )}
          </div>
        )}

        {singleUpload && (
          <div className="drop-floating-dock hig-glass p-3.5 animate-float-in">
            <div className="flex items-center justify-between gap-2">
              <span className="hig-card-title truncate">{singleUpload.fileName}</span>
              <button
                type="button"
                onClick={singleUpload.abort}
                className="hig-btn text-destructive-text shrink-0"
                data-variant="ghost"
                data-size="sm"
              >
                取消上传
              </button>
            </div>
            <div className="mt-2 h-1.5 drop-progress-track">
              <div
                className="h-full drop-progress-fill"
                style={{
                  width: `${
                    singleUpload.total > 0
                      ? Math.min(100, Math.round((singleUpload.loaded / singleUpload.total) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between hig-caption hig-tabular-nums">
              <span>
                {singleUpload.targetName ? `定向 → ${singleUpload.targetName}` : '上传至房间暂存'} ·{' '}
                {formatSpeed(singleUpload.speedBps)}
              </span>
              <span className="hig-mono">
                {singleUpload.total > 0
                  ? `${Math.min(100, Math.round((singleUpload.loaded / singleUpload.total) * 100))}%`
                  : '0%'}
              </span>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Multi-task (>= 2): single compact collapsible glass panel (never floods mobile screen)
  const activePipesCount = outgoingPipes.filter((t) => !isTerminalPipeStatus(t.status)).length;
  const activeCount = activePipesCount + uploadTasks.length;
  const completedCount = outgoingPipes.filter((t) => t.status === 'completed').length;
  const failedCount = outgoingPipes.filter(
    (t) => t.status === 'rejected' || t.status === 'cancelled' || t.status === 'failed'
  ).length;
  const hasFinishedOutgoing = completedCount + failedCount > 0;

  const summaryText =
    activeCount > 0
      ? `正在传输 ${activeCount} / ${totalCount} 项`
      : failedCount > 0
        ? `已结束（${completedCount} 成功 · ${failedCount} 失败）`
        : `已完整发送 ${completedCount} 个文件`;

  return (
    <div
      onMouseEnter={() => onDockHoverChange(true)}
      onMouseLeave={() => onDockHoverChange(false)}
      className={`fixed right-4 z-40 w-[calc(100vw-2rem)] max-w-sm ${positionClass}`}
    >
      <div className="drop-floating-dock hig-glass overflow-hidden animate-float-in">
        {/* Compact Aggregated Header */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-border-subtle">
          <div className="flex items-center gap-2 min-w-0">
            {activeCount > 0 ? (
              <Loader2 className="w-4 h-4 animate-spin text-accent-text shrink-0" />
            ) : failedCount > 0 ? (
              <XCircle className="w-4 h-4 text-destructive-text shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-success-text shrink-0" />
            )}
            <span className="hig-body font-semibold text-text-primary truncate hig-tabular-nums">
              {summaryText}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {hasFinishedOutgoing && (
              <button
                type="button"
                onClick={onClearFinishedOutgoing}
                className="hig-btn"
                data-variant="ghost"
                data-size="sm"
              >
                清空已结束
              </button>
            )}
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              className="hig-btn hig-btn-icon"
              data-variant="ghost"
              data-size="sm"
              aria-label={collapsed ? '展开传输列表' : '收起传输列表'}
              data-tooltip={collapsed ? '展开传输列表' : '收起传输列表'}
            >
              {collapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Compact Scrollable Task Rows */}
        {!collapsed && (
          <div className="max-h-[34vh] sm:max-h-60 overflow-y-auto divide-y divide-border-subtle">
            {outgoingPipes.map((pipeTask) => {
              const terminal = isTerminalPipeStatus(pipeTask.status);
              const pct =
                pipeTask.totalBytes > 0
                  ? Math.min(100, Math.round((pipeTask.bytesTransferred / pipeTask.totalBytes) * 100))
                  : 0;

              return (
                <div key={pipeTask.id} className="px-3.5 py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Zap className="w-3.5 h-3.5 text-accent-text shrink-0" />
                      <span className="hig-body text-text-primary font-medium truncate">
                        {pipeTask.offer.fileName}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!terminal ? (
                        <>
                          <span className="hig-caption hig-mono hig-tabular-nums">
                            {pipeTask.status === 'waiting_accept' ? '等待' : `${pct}%`}
                          </span>
                          <button
                            type="button"
                            onClick={() => onCancelPipe(pipeTask)}
                            className="hig-btn hig-btn-icon text-destructive-text"
                            data-variant="ghost"
                            data-size="sm"
                            aria-label="取消传输"
                            data-tooltip="取消传输"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <>
                          {pipeTask.status === 'completed' ? (
                            <CheckCircle2 className="w-4 h-4 text-success-text shrink-0" />
                          ) : (
                            <XCircle className="w-4 h-4 text-destructive-text shrink-0" />
                          )}
                          <button
                            type="button"
                            onClick={() => onDismissOutgoing(pipeTask.id)}
                            className="hig-btn hig-btn-icon"
                            data-variant="ghost"
                            data-size="sm"
                            aria-label="移除该记录"
                            data-tooltip="移除该记录"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {!terminal && (
                    <>
                      <div className="h-1 drop-progress-track">
                        <div
                          className="h-full drop-progress-fill"
                          style={{ width: `${pipeTask.totalBytes > 0 ? pct : 10}%` }}
                        />
                      </div>
                      <div className="hig-caption hig-tabular-nums truncate">
                        → {pipeTask.offer.targetPeerName} ·{' '}
                        {pipeTask.status === 'waiting_accept'
                          ? '等待确认'
                          : formatSpeed(pipeTask.speedBps)}
                      </div>
                    </>
                  )}

                  {pipeTask.status === 'completed' && (
                    <div className="hig-caption text-success-text hig-tabular-nums truncate">
                      → {pipeTask.offer.targetPeerName} · 已接收{' '}
                      {formatBytes(pipeTask.bytesTransferred || pipeTask.totalBytes)}
                    </div>
                  )}

                  {(pipeTask.status === 'rejected' ||
                    pipeTask.status === 'cancelled' ||
                    pipeTask.status === 'failed') && (
                    <div className="hig-caption text-destructive-text truncate">
                      → {pipeTask.offer.targetPeerName} · {pipeTask.reason || '未完成'}
                    </div>
                  )}
                </div>
              );
            })}

            {uploadTasks.map((task) => {
              const pct =
                task.total > 0 ? Math.min(100, Math.round((task.loaded / task.total) * 100)) : 0;
              return (
                <div key={task.id} className="px-3.5 py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <UploadCloud className="w-3.5 h-3.5 text-accent-text shrink-0" />
                      <span className="hig-body text-text-primary font-medium truncate">
                        {task.fileName}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="hig-caption hig-mono hig-tabular-nums">{pct}%</span>
                      <button
                        type="button"
                        onClick={task.abort}
                        className="hig-btn hig-btn-icon text-destructive-text"
                        data-variant="ghost"
                        data-size="sm"
                        aria-label="取消上传"
                        data-tooltip="取消上传"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="h-1 drop-progress-track">
                    <div className="h-full drop-progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                  <div className="hig-caption hig-tabular-nums truncate">
                    {task.targetName ? `定向 → ${task.targetName}` : '上传至房间暂存'} ·{' '}
                    {formatSpeed(task.speedBps)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
