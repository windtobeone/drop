import React, { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Flame,
  Inbox,
  QrCode,
  Trash2,
} from 'lucide-react';
import type { TempItem } from '../types/api';
import { copyTextSafe } from '../lib/clipboard';
import { extractFirstHttpUrl, formatBytes, formatCountdown } from '../lib/format';

interface RoomFeedProps {
  items: TempItem[];
  selfId: string;
  onDelete: (item: TempItem) => void;
  onShowItemQr: (item: TempItem) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function renderFileIcon(item: TempItem) {
  if (item.kind === 'text') return <FileText className="w-5 h-5" />;
  const mime = item.mimeType.toLowerCase();
  const name = item.name.toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|heic)$/.test(name)) {
    return <FileImage className="w-5 h-5" />;
  }
  if (mime.startsWith('video/') || /\.(mp4|mkv|mov|webm|avi)$/.test(name)) {
    return <FileVideo className="w-5 h-5" />;
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|flac|aac|ogg)$/.test(name)) {
    return <FileAudio className="w-5 h-5" />;
  }
  if (/\.(zip|tar|gz|7z|rar|xz|tgz)$/.test(name)) {
    return <FileArchive className="w-5 h-5" />;
  }
  if (/\.(ts|tsx|js|jsx|go|py|rs|java|json|yaml|yml|md|sh|sql)$/.test(name)) {
    return <FileCode className="w-5 h-5" />;
  }
  return <File className="w-5 h-5" />;
}

export const RoomFeed: React.FC<RoomFeedProps> = ({
  items,
  selfId,
  onDelete,
  onShowItemQr,
  onNotify,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedTextIds, setExpandedTextIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleCopy = async (id: string, value: string, label: string) => {
    const ok = await copyTextSafe(value);
    if (ok) {
      setCopiedId(id);
      onNotify(`${label}已复制`, 'success');
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } else {
      onNotify('复制失败，请手动选中复制', 'error');
    }
  };

  return (
    <section className="glass-panel rounded-3xl p-4 sm:p-5 flex-1 flex flex-col min-h-[260px]">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            房间暂存栏
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            发完即可关闭页面，到期或领完后自动清理不留存
          </p>
        </div>
        <span className="text-xs font-medium px-2.5 py-1 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
          {items.length} 项
        </span>
      </div>

      {items.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-10 text-center text-slate-400 dark:text-slate-500">
          <Inbox className="w-10 h-10 mb-2 opacity-60" />
          <div className="text-sm font-medium text-slate-600 dark:text-slate-400">
            当前房间暂无暂存内容
          </div>
          <div className="text-xs mt-1">
            拖拽文件或发送文本后，所有同房间设备会实时同步显示
          </div>
        </div>
      ) : (
        <div className="space-y-2.5 overflow-y-auto subtle-scroll max-h-[460px] pr-1">
          {items.map((item) => {
            const isTargetedToMe = Boolean(item.targetPeerId && item.targetPeerId === selfId);
            const isTargetedByMe = Boolean(item.targetPeerId && item.senderId === selfId);
            const isBurn = item.kind === 'file' && item.maxDownloads > 0;
            const urlInText = item.kind === 'text' ? extractFirstHttpUrl(item.textContent) : null;
            const isExpanded = Boolean(expandedTextIds[item.id]);

            return (
              <article
                key={item.id}
                className={`rounded-2xl p-3.5 border transition-colors animate-float-in ${
                  isTargetedToMe
                    ? 'border-brand-300 dark:border-brand-500/40 bg-brand-50/40 dark:bg-brand-500/10'
                    : 'border-slate-200/80 dark:border-slate-800 bg-white/75 dark:bg-slate-900/65'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      item.kind === 'text'
                        ? 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
                        : 'bg-brand-500/10 text-brand-600 dark:text-brand-400'
                    }`}
                  >
                    {renderFileIcon(item)}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate max-w-full">
                        {item.kind === 'file' ? item.name : '文本片段'}
                      </h3>
                      {isTargetedToMe && (
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-brand-500 text-white">
                          定向给你
                        </span>
                      )}
                      {isTargetedByMe && !isTargetedToMe && (
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                          已定向发送
                        </span>
                      )}
                      {isBurn && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          <Flame className="w-2.5 h-2.5" />
                          {item.downloadCount}/{item.maxDownloads} 次后销毁
                        </span>
                      )}
                    </div>

                    {item.kind === 'text' && (
                      <div className="mt-1.5">
                        <pre
                          className={`whitespace-pre-wrap break-words font-sans text-xs text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/80 rounded-xl p-2.5 ${
                            isExpanded ? '' : 'line-clamp-4'
                          }`}
                        >
                          {item.textContent}
                        </pre>
                        {item.textContent.length > 200 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTextIds((prev) => ({
                                ...prev,
                                [item.id]: !prev[item.id],
                              }))
                            }
                            className="text-[11px] text-brand-600 dark:text-brand-400 mt-1 hover:underline"
                          >
                            {isExpanded ? '收起内容' : '展开全部'}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>来自 {item.senderName}</span>
                      {item.kind === 'file' && <span>{formatBytes(item.size)}</span>}
                      {item.kind === 'file' && !isBurn && item.downloadCount > 0 && (
                        <span>已下载 {item.downloadCount} 次</span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopy(`code_${item.id}`, item.code, '取件码')}
                        title="点击复制取件码"
                        className="font-mono font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded hover:bg-brand-50 dark:hover:bg-brand-500/20 hover:text-brand-600 transition-colors"
                      >
                        #{item.code}
                      </button>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatCountdown(item.expiresAt, nowMs)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Action Row */}
                <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-end gap-2">
                  {item.kind === 'file' ? (
                    <>
                      <a
                        href={item.downloadUrl}
                        download={item.name}
                        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-xs font-medium transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        下载
                      </a>
                      <button
                        type="button"
                        onClick={() => onShowItemQr(item)}
                        className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition-colors"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        扫码下
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCopy(item.id, item.textContent, '文本')}
                        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-xs font-medium transition-colors"
                      >
                        {copiedId === item.id ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        复制文本
                      </button>
                      {urlInText && (
                        <a
                          href={urlInText}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          打开链接
                        </a>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => onDelete(item)}
                    title="立即销毁此项"
                    className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 text-xs transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    销毁
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

