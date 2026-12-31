import React from 'react';
import { CheckCircle2, Download, Loader2, XCircle } from 'lucide-react';
import type { ActivePipeTask } from '../types/transfer';
import { formatBytes, formatSpeed } from '../lib/format';
import { HigDialog } from './HigDialog';

interface IncomingPipeDialogProps {
  task: ActivePipeTask | null;
  otherSendersCount: number;
  onAcceptPipe: (task: ActivePipeTask) => void;
  onRejectPipe: (task: ActivePipeTask) => void;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissIncoming: (pipeId: string) => void;
}

export const IncomingPipeDialog: React.FC<IncomingPipeDialogProps> = ({
  task,
  otherSendersCount,
  onAcceptPipe,
  onRejectPipe,
  onCancelPipe,
  onDismissIncoming,
}) => {
  const canDismiss = Boolean(
    task &&
      task.status !== 'waiting_accept' &&
      task.status !== 'waiting_upload' &&
      task.status !== 'streaming'
  );

  const isStreaming =
    task?.status === 'waiting_upload' || task?.status === 'streaming';

  const pct =
    task && task.totalBytes > 0
      ? Math.min(100, (task.bytesTransferred / task.totalBytes) * 100)
      : 15;

  const renderFooter = () => {
    if (!task) return undefined;
    if (task.status === 'waiting_accept') {
      return (
        <>
          <button
            type="button"
            onClick={() => onAcceptPipe(task)}
            className="hig-btn"
            data-variant="primary"
            data-size="md"
          >
            <Download className="w-4 h-4" />
            接收文件
          </button>
          <button
            type="button"
            onClick={() => onRejectPipe(task)}
            className="hig-btn"
            data-variant="secondary"
            data-size="md"
          >
            拒绝传输
          </button>
        </>
      );
    }
    if (isStreaming) {
      return (
        <button
          type="button"
          onClick={() => onCancelPipe(task)}
          className="hig-btn"
          data-variant="secondary"
          data-size="md"
        >
          取消传输
        </button>
      );
    }
    return (
      <>
        {task.status === 'completed' && task.savedBlobUrl && (
          <a
            href={task.savedBlobUrl}
            download={task.offer.fileName}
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
          onClick={() => onDismissIncoming(task.id)}
          className="hig-btn"
          data-variant="secondary"
          data-size="md"
        >
          {otherSendersCount > 0 ? '处理下一项' : '关闭窗口'}
        </button>
      </>
    );
  };

  return (
    <HigDialog
      open={Boolean(task)}
      title="收到零落盘直通文件"
      subtitle={
        task
          ? otherSendersCount > 0
            ? `来自 ${task.offer.senderName}（另有 ${otherSendersCount} 项待处理）`
            : `来自 ${task.offer.senderName}`
          : undefined
      }
      size="sm"
      closeOnBackdrop={false}
      closeOnEsc={canDismiss}
      showCloseButton={canDismiss}
      onClose={() => {
        if (task) onDismissIncoming(task.id);
      }}
      footer={renderFooter()}
    >
      {task && (
        <div className="space-y-4">
          <div className="hig-card-subtle">
            <div className="flex items-start justify-between gap-2">
              <div className="hig-card-title break-all">{task.offer.fileName}</div>
              <span className="hig-badge shrink-0 whitespace-nowrap" data-variant="accent">
                内存直通
              </span>
            </div>
            <div className="hig-caption hig-tabular-nums mt-1.5">
              文件大小：{formatBytes(task.offer.fileSize)} · 内存流实时直通，服务器不留存文件
            </div>
          </div>

          {isStreaming && (
            <div className="space-y-2">
              <div className="flex items-center justify-between hig-caption text-text-primary hig-tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent-text" />
                  {task.status === 'waiting_upload'
                    ? '正在等待发送端开始推流…'
                    : task.speedBps > 0
                      ? `正在直通接收 ${formatSpeed(task.speedBps)}`
                      : '正在高速直通接收…'}
                </span>
                <span className="hig-mono">
                  {task.totalBytes > 0
                    ? `${Math.min(100, Math.round((task.bytesTransferred / task.totalBytes) * 100))}%`
                    : formatBytes(task.bytesTransferred)}
                </span>
              </div>
              <div className="h-2 drop-progress-track">
                <div className="h-full drop-progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <div className="hig-caption hig-tabular-nums">
                已接收 {formatBytes(task.bytesTransferred)} / {formatBytes(task.totalBytes)}
              </div>
            </div>
          )}

          {task.status === 'completed' && (
            <div className="hig-banner" data-variant="success">
              <span className="inline-flex items-center gap-2 hig-caption text-success-text font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {task.savedBlobUrl
                  ? '直通接收已完成，已触发保存；若浏览器未自动下载，请点击下方「重新保存文件」'
                  : '直通接收已完成，浏览器已将文件保存至本地'}
              </span>
            </div>
          )}

          {(task.status === 'cancelled' || task.status === 'failed') && (
            <div className="hig-banner" data-variant="destructive">
              <span className="inline-flex items-center gap-2 hig-caption text-destructive-text font-medium">
                <XCircle className="w-4 h-4 shrink-0" />
                {task.reason || '直通传输已中断'}
              </span>
            </div>
          )}
        </div>
      )}
    </HigDialog>
  );
};
