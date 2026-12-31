import React from 'react';
import { CheckCircle2, Loader2, X, XCircle, Zap } from 'lucide-react';
import type { ActivePipeTask, TempUploadTask } from '../types/transfer';
import { formatBytes, formatSpeed } from '../lib/format';

interface TransferDockProps {
  outgoingPipes: ActivePipeTask[];
  uploadTasks: TempUploadTask[];
  hasFloatingBatchBar: boolean;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissOutgoing: (pipeId: string) => void;
}

export const TransferDock: React.FC<TransferDockProps> = ({
  outgoingPipes,
  uploadTasks,
  hasFloatingBatchBar,
  onCancelPipe,
  onDismissOutgoing,
}) => {
  if (outgoingPipes.length === 0 && uploadTasks.length === 0) {
    return null;
  }

  return (
    <div
      className={`fixed right-4 z-40 w-[calc(100vw-2rem)] max-w-sm max-h-[60vh] overflow-y-auto space-y-2.5 pr-0.5 ${
        hasFloatingBatchBar
          ? 'bottom-[132px] sm:bottom-4'
          : 'bottom-[max(1rem,env(safe-area-inset-bottom))]'
      }`}
    >
      {outgoingPipes.map((pipeTask) => {
        const isTerminal =
          pipeTask.status === 'completed' ||
          pipeTask.status === 'rejected' ||
          pipeTask.status === 'cancelled' ||
          pipeTask.status === 'failed';
        const isActive =
          pipeTask.status === 'waiting_accept' ||
          pipeTask.status === 'waiting_upload' ||
          pipeTask.status === 'streaming';
        const pct =
          pipeTask.totalBytes > 0
            ? Math.min(100, (pipeTask.bytesTransferred / pipeTask.totalBytes) * 100)
            : 10;

        return (
          <div key={pipeTask.id} className="drop-floating-dock hig-glass p-4 animate-float-in">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1 hig-caption text-accent-text font-medium">
                  <Zap className="w-3.5 h-3.5 shrink-0" />
                  <span>零落盘直通 → {pipeTask.offer.targetPeerName}</span>
                </div>
                <div className="hig-card-title truncate mt-0.5">{pipeTask.offer.fileName}</div>
              </div>
              {isTerminal && (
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

            {isActive && (
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                    {pipeTask.status === 'waiting_accept'
                      ? '等待对方确认接收…'
                      : `推流中 ${formatSpeed(pipeTask.speedBps)}`}
                  </span>
                  <span className="hig-mono">
                    {pipeTask.totalBytes > 0 ? `${Math.round(pct)}%` : '0%'}
                  </span>
                </div>
                <div className="h-1.5 drop-progress-track">
                  <div className="h-full drop-progress-fill" style={{ width: `${pct}%` }} />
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
        );
      })}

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
  );
};
