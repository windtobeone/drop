import React, { useState } from 'react';
import {
  CheckCircle2,
  Download,
  Loader2,
  Send,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import type { PeerInfo, PipeOffer, TempItem } from '../types/api';
import { formatBytes, formatSpeed } from '../lib/format';

export interface ActivePipeTask {
  id: string;
  direction: 'outgoing' | 'incoming';
  offer: PipeOffer;
  downloadUrl?: string;
  status: 'waiting_accept' | 'waiting_upload' | 'streaming' | 'completed' | 'rejected' | 'cancelled' | 'failed';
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
  onAcceptPipe: (task: ActivePipeTask) => void;
  onRejectPipe: (task: ActivePipeTask) => void;
  onCancelPipe: (task: ActivePipeTask) => void;
  onDismissPipe: (direction: 'incoming' | 'outgoing') => void;
  onCloseTextModal: () => void;
  onSubmitPeerText: (peer: PeerInfo, content: string) => Promise<void>;
  onClosePickup: () => void;
  onCopyText: (content: string) => void;
}

export const TransferModal: React.FC<TransferModalProps> = ({
  incomingOffer,
  outgoingPipe,
  uploadTasks,
  textTargetPeer,
  pickupItem,
  onAcceptPipe,
  onRejectPipe,
  onCancelPipe,
  onDismissPipe,
  onCloseTextModal,
  onSubmitPeerText,
  onClosePickup,
  onCopyText,
}) => {
  const [peerText, setPeerText] = useState('');
  const [sendingPeerText, setSendingPeerText] = useState(false);

  const handlePeerTextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!textTargetPeer || !peerText.trim() || sendingPeerText) return;
    setSendingPeerText(true);
    try {
      await onSubmitPeerText(textTargetPeer, peerText);
      setPeerText('');
      onCloseTextModal();
    } finally {
      setSendingPeerText(false);
    }
  };

  return (
    <>
      {/* Incoming Zero-Disk Pipe Modal */}
      {incomingOffer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl glass-panel p-6 animate-float-in">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-brand-500 text-white flex items-center justify-center shadow-sm">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    收到零落盘直通文件
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    来自 <strong className="text-slate-700 dark:text-slate-200">{incomingOffer.offer.senderName}</strong>
                  </p>
                </div>
              </div>
              {incomingOffer.status !== 'waiting_accept' && incomingOffer.status !== 'streaming' && (
                <button
                  type="button"
                  onClick={() => onDismissPipe('incoming')}
                  className="text-slate-400 hover:text-slate-600"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            <div className="mt-4 rounded-2xl bg-slate-100/80 dark:bg-slate-800/80 p-4">
              <div className="text-sm font-semibold text-slate-900 dark:text-white break-all">
                {incomingOffer.offer.fileName}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 flex items-center justify-between">
                <span>大小：{formatBytes(incomingOffer.offer.fileSize)}</span>
                <span className="text-brand-600 dark:text-brand-400 font-medium">纯内存直通 · 不写服务器盘</span>
              </div>
            </div>

            {incomingOffer.status === 'waiting_accept' && (
              <div className="mt-5 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => onRejectPipe(incomingOffer)}
                  className="h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  拒绝
                </button>
                <button
                  type="button"
                  onClick={() => onAcceptPipe(incomingOffer)}
                  className="h-10 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                >
                  <Download className="w-4 h-4" />
                  接收并下载
                </button>
              </div>
            )}

            {(incomingOffer.status === 'waiting_upload' || incomingOffer.status === 'streaming') && (
              <div className="mt-4 space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500" />
                    {incomingOffer.status === 'waiting_upload' ? '正在等待发送方开始推流…' : '正在高速直通接收…'}
                  </span>
                  <span className="font-mono">
                    {incomingOffer.totalBytes > 0
                      ? `${Math.min(100, Math.round((incomingOffer.bytesTransferred / incomingOffer.totalBytes) * 100))}%`
                      : formatBytes(incomingOffer.bytesTransferred)}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-brand-500 transition-all duration-200"
                    style={{
                      width: `${
                        incomingOffer.totalBytes > 0
                          ? Math.min(100, (incomingOffer.bytesTransferred / incomingOffer.totalBytes) * 100)
                          : 15
                      }%`,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>
                    {formatBytes(incomingOffer.bytesTransferred)} / {formatBytes(incomingOffer.totalBytes)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onCancelPipe(incomingOffer)}
                    className="text-rose-500 hover:underline font-medium"
                  >
                    取消传输
                  </button>
                </div>
              </div>
            )}

            {incomingOffer.status === 'completed' && (
              <div className="mt-4 flex items-center justify-between rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-3.5 py-2.5 text-xs font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  直通接收已完成（浏览器已保存文件）
                </span>
                <button type="button" onClick={() => onDismissPipe('incoming')} className="underline">
                  关闭
                </button>
              </div>
            )}

            {(incomingOffer.status === 'cancelled' || incomingOffer.status === 'failed') && (
              <div className="mt-4 flex items-center justify-between rounded-xl bg-rose-500/10 text-rose-700 dark:text-rose-300 px-3.5 py-2.5 text-xs font-medium">
                <span className="inline-flex items-center gap-1.5">
                  <XCircle className="w-4 h-4" />
                  {incomingOffer.reason || '传输已中断'}
                </span>
                <button type="button" onClick={() => onDismissPipe('incoming')} className="underline">
                  关闭
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Directed Text Modal */}
      {textTargetPeer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl glass-panel p-5 animate-float-in">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  定向发送文本给 {textTargetPeer.displayName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  仅对方与你可见，纯内存存储到期自动清除
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseTextModal}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handlePeerTextSubmit} className="space-y-3">
              <textarea
                rows={4}
                autoFocus
                value={peerText}
                onChange={(e) => setPeerText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    void handlePeerTextSubmit(e);
                  }
                }}
                placeholder="输入要定向发送给对方的文字或链接…"
                className="w-full rounded-2xl p-3 text-sm bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500/40 resize-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onCloseTextModal}
                  className="h-9 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!peerText.trim() || sendingPeerText}
                  className="h-9 px-4 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  立即发送
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Pickup Code Lookup Result Modal */}
      {pickupItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-3xl glass-panel p-5 animate-float-in">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  取件码 #{pickupItem.code}
                </h3>
                <p className="text-xs text-slate-500">来自 {pickupItem.senderName}</p>
              </div>
              <button
                type="button"
                onClick={onClosePickup}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {pickupItem.kind === 'file' ? (
              <div className="rounded-2xl bg-slate-100/80 dark:bg-slate-800/80 p-4 space-y-3">
                <div className="text-sm font-semibold break-all">{pickupItem.name}</div>
                <div className="text-xs text-slate-500">文件大小：{formatBytes(pickupItem.size)}</div>
                <a
                  href={pickupItem.downloadUrl}
                  download={pickupItem.name}
                  onClick={onClosePickup}
                  className="w-full h-10 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  立即下载文件
                </a>
              </div>
            ) : (
              <div className="space-y-3">
                <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs bg-slate-100 dark:bg-slate-800 rounded-2xl p-3.5">
                  {pickupItem.textContent}
                </pre>
                <button
                  type="button"
                  onClick={() => {
                    onCopyText(pickupItem.textContent);
                    onClosePickup();
                  }}
                  className="w-full h-10 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-sm font-medium"
                >
                  复制文本内容
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Floating Progress Dock (Outgoing Pipe + Temp Uploads) */}
      {(outgoingPipe || uploadTasks.length > 0) && (
        <div className="fixed bottom-4 right-4 z-40 w-[calc(100vw-2rem)] max-w-sm space-y-2.5">
          {outgoingPipe && (
            <div className="rounded-2xl glass-panel p-4 animate-float-in">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 dark:text-brand-400">
                    <Zap className="w-3.5 h-3.5" />
                    零落盘直通 → {outgoingPipe.offer.targetPeerName}
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate mt-0.5">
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
                    className="text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {(outgoingPipe.status === 'waiting_accept' ||
                outgoingPipe.status === 'waiting_upload' ||
                outgoingPipe.status === 'streaming') && (
                <div className="mt-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500" />
                      {outgoingPipe.status === 'waiting_accept'
                        ? '等待对方点击接收…'
                        : `推流中 ${formatSpeed(outgoingPipe.speedBps)}`}
                    </span>
                    <span className="font-mono">
                      {outgoingPipe.totalBytes > 0
                        ? `${Math.min(100, Math.round((outgoingPipe.bytesTransferred / outgoingPipe.totalBytes) * 100))}%`
                        : '0%'}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className="h-full bg-brand-500 transition-all duration-200"
                      style={{
                        width: `${
                          outgoingPipe.totalBytes > 0
                            ? Math.min(100, (outgoingPipe.bytesTransferred / outgoingPipe.totalBytes) * 100)
                            : 10
                        }%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      {formatBytes(outgoingPipe.bytesTransferred)} / {formatBytes(outgoingPipe.totalBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCancelPipe(outgoingPipe)}
                      className="text-rose-500 hover:underline font-medium"
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {outgoingPipe.status === 'completed' && (
                <div className="mt-2 text-xs text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  对方已完整接收（0 字节落盘）
                </div>
              )}

              {(outgoingPipe.status === 'rejected' ||
                outgoingPipe.status === 'cancelled' ||
                outgoingPipe.status === 'failed') && (
                <div className="mt-2 text-xs text-rose-600 dark:text-rose-400 inline-flex items-center gap-1">
                  <XCircle className="w-3.5 h-3.5" />
                  {outgoingPipe.reason || '传输未完成'}
                </div>
              )}
            </div>
          )}

          {uploadTasks.map((task) => {
            const pct = task.total > 0 ? Math.min(100, Math.round((task.loaded / task.total) * 100)) : 0;
            return (
              <div key={task.id} className="rounded-2xl glass-panel p-3.5 animate-float-in">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {task.fileName}
                  </span>
                  <button
                    type="button"
                    onClick={task.abort}
                    className="text-rose-500 hover:underline shrink-0"
                  >
                    取消
                  </button>
                </div>
                <div className="mt-2 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-brand-500 transition-all duration-150"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                  <span>
                    {task.targetName ? `定向 → ${task.targetName}` : '上传到房间暂存'} · {formatSpeed(task.speedBps)}
                  </span>
                  <span className="font-mono">{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};

