import React, { useEffect, useMemo, useState } from 'react';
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
  HardDrive,
  Inbox,
  KeyRound,
  QrCode,
  Search,
  Trash2,
} from 'lucide-react';
import type { StorageUsage, TempItem } from '../types/api';
import type { ToastVariant } from './ToastStack';
import { copyTextSafe } from '../lib/clipboard';
import { extractFirstHttpUrl, formatBytes, formatCountdown } from '../lib/format';

interface RoomFeedProps {
  items: TempItem[];
  storage: StorageUsage;
  selfId: string;
  canDeleteItem: (item: TempItem) => boolean;
  onRequestDelete: (item: TempItem) => void;
  onShowItemQr: (item: TempItem) => void;
  onLookupCode: (code: string) => Promise<void>;
  onNotify: (msg: string, variant?: ToastVariant) => void;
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
  storage,
  selfId,
  canDeleteItem,
  onRequestDelete,
  onShowItemQr,
  onLookupCode,
  onNotify,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedTextIds, setExpandedTextIds] = useState<Record<string, boolean>>({});
  const [kindFilter, setKindFilter] = useState<'all' | 'file' | 'text'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [searchingCode, setSearchingCode] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const hasActiveFilter = kindFilter !== 'all' || searchQuery.trim() !== '';

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.code.toLowerCase().includes(q) ||
        item.senderName.toLowerCase().includes(q) ||
        (item.kind === 'text' && item.textContent.toLowerCase().includes(q))
      );
    });
  }, [items, kindFilter, searchQuery]);

  const handleCopy = async (id: string, value: string) => {
    const ok = await copyTextSafe(value);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } else {
      onNotify('无法写入剪贴板，请手动选中复制', 'destructive');
    }
  };

  const resetFilters = () => {
    setKindFilter('all');
    setSearchQuery('');
  };

  const handleCodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = codeInput.trim().toUpperCase();
    if (!cleaned || searchingCode) return;
    setSearchingCode(true);
    try {
      await onLookupCode(cleaned);
      setCodeInput('');
    } finally {
      setSearchingCode(false);
    }
  };

  const usagePct =
    storage.max > 0 ? Math.min(100, Math.round((storage.used / storage.max) * 100)) : 0;

  return (
    <section className="hig-card flex-1 flex flex-col min-h-[280px]">
      <div className="flex flex-wrap items-start justify-between gap-2.5 mb-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="hig-section-title">房间暂存栏</h2>
            <span className="hig-badge hig-tabular-nums">共 {items.length} 项</span>
          </div>
          <p className="hig-caption mt-0.5">
            发完即可关闭页面，到期或领完后自动清理不留存
          </p>
        </div>

        {/* Storage Quota Meter (Moved from 56px Header to Storage Card) */}
        <div
          className="flex items-center gap-2 hig-caption hig-tabular-nums pt-0.5"
          aria-label={`暂存空间已用 ${formatBytes(storage.used)}，上限 ${formatBytes(storage.max)}`}
        >
          <HardDrive className="w-3.5 h-3.5 text-text-tertiary shrink-0" />
          <span className="whitespace-nowrap">
            {formatBytes(storage.used)} / {formatBytes(storage.max)}
          </span>
          <div className="w-16 h-1.5 drop-progress-track shrink-0">
            <div
              className="h-full drop-progress-fill"
              data-warn={usagePct >= 80 ? 'true' : undefined}
              style={{ width: `${usagePct}%` }}
            />
          </div>
        </div>
      </div>

      {/* Dedicated Pickup Code Lookup Bar (Receive Area) */}
      <form onSubmit={handleCodeSubmit} className="flex items-center gap-2 mb-3">
        <div className="relative flex-1 min-w-0">
          <KeyRound className="w-4 h-4 text-text-tertiary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
            placeholder="输入 4–8 位取件码，领取私密或跨房间暂存内容"
            aria-label="输入取件码"
            maxLength={8}
            className="hig-input hig-mono pl-9 w-full tracking-wider"
            data-size="md"
          />
        </div>
        <button
          type="submit"
          disabled={!codeInput.trim()}
          aria-busy={searchingCode ? 'true' : undefined}
          className="hig-btn shrink-0"
          data-variant="secondary"
          data-size="md"
        >
          <Search className="w-4 h-4" />
          查找取件
        </button>
      </form>

      {/* Filter Bar (shown whenever room has items or active filter) */}
      {(items.length > 0 || hasActiveFilter) && (
        <div className="hig-filter-bar mb-3">
          <div className="hig-filter-group">
            <div className="hig-tabs-segmented" role="tablist" aria-label="按类型筛选暂存">
              <button
                type="button"
                role="tab"
                aria-selected={kindFilter === 'all'}
                onClick={() => setKindFilter('all')}
              >
                全部
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={kindFilter === 'file'}
                onClick={() => setKindFilter('file')}
              >
                文件
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={kindFilter === 'text'}
                onClick={() => setKindFilter('text')}
              >
                文本
              </button>
            </div>

            <div className="relative flex-1 min-w-[160px] max-w-[240px]">
              <Search className="w-3.5 h-3.5 text-text-tertiary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选名称、取件码或发送者"
                aria-label="筛选暂存内容"
                className="hig-input pl-8"
                data-size="sm"
              />
            </div>

            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetFilters}
                className="hig-btn"
                data-variant="ghost"
                data-size="sm"
              >
                清空筛选
              </button>
            )}
          </div>
        </div>
      )}

      {/* Empty State Dichotomy: Initial Empty vs Filtered Empty */}
      {items.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-10 text-center">
          <Inbox className="w-9 h-9 text-text-tertiary mb-2" />
          <div className="hig-card-title text-text-secondary">当前房间暂无暂存内容</div>
          <p className="hig-caption mt-1">
            公开投放的内容会实时同步至此；凭码私密投放仅本机可见，他人需凭取件码或扫码领取
          </p>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center py-10 text-center">
          <Search className="w-9 h-9 text-text-tertiary mb-2" />
          <div className="hig-card-title text-text-secondary">未找到匹配的暂存内容</div>
          <p className="hig-caption mt-1">请调整筛选关键字或重置类型筛选</p>
          <div className="mt-3">
            <button
              type="button"
              onClick={resetFilters}
              className="hig-btn"
              data-variant="secondary"
              data-size="sm"
            >
              清空筛选条件
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 overflow-y-auto max-h-[460px] pr-1">
          {filteredItems.map((item) => {
            const targetIds =
              item.targetPeerIds && item.targetPeerIds.length > 0
                ? item.targetPeerIds
                : item.targetPeerId
                  ? [item.targetPeerId]
                  : [];
            const targetNames = item.targetPeerNames || [];
            const isTargeted = targetIds.length > 0;
            const isCodePrivate = item.visibility === 'code';
            const isTargetedToMe = Boolean(selfId && targetIds.includes(selfId));
            const isTargetedByMe = Boolean(isTargeted && item.senderId === selfId);
            const allowDelete = canDeleteItem(item);
            const isBurn = item.kind === 'file' && item.maxDownloads > 0;
            const urlInText = item.kind === 'text' ? extractFirstHttpUrl(item.textContent) : null;
            const isExpanded = Boolean(expandedTextIds[item.id]);
            const targetSummary =
              targetNames.length > 1
                ? `已定向给 ${targetNames[0]} 等 ${targetIds.length} 人`
                : targetNames.length === 1
                  ? `已定向给 ${targetNames[0]}`
                  : `已定向给 ${targetIds.length} 台设备`;

            return (
              <article
                key={item.id}
                data-targeted={isTargetedToMe ? 'true' : undefined}
                className="drop-feed-item p-3.5 animate-float-in"
              >
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-md bg-accent-subtle text-accent-text flex items-center justify-center shrink-0">
                    {renderFileIcon(item)}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="hig-card-title truncate max-w-full">
                        {item.kind === 'file' ? item.name : '文本片段'}
                      </h3>
                      {isCodePrivate && (
                        <span
                          className="hig-badge whitespace-nowrap"
                          data-variant="accent"
                          data-tooltip="仅发件人列表可见，他人须凭取件码或扫码领取"
                        >
                          凭码私密
                        </span>
                      )}
                      {isTargetedToMe && (
                        <span
                          className="hig-badge hig-tabular-nums"
                          data-variant="accent"
                          data-tooltip={
                            targetNames.length > 1 ? `接收设备：${targetNames.join('、')}` : undefined
                          }
                        >
                          {targetIds.length > 1 ? `定向群发 · ${targetIds.length} 人` : '定向给你'}
                        </span>
                      )}
                      {isTargetedByMe && !isTargetedToMe && (
                        <span
                          className="hig-badge hig-tabular-nums"
                          data-tooltip={
                            targetNames.length > 1 ? `接收设备：${targetNames.join('、')}` : undefined
                          }
                        >
                          {targetSummary}
                        </span>
                      )}
                      {isBurn && (
                        <span className="hig-badge hig-tabular-nums" data-variant="warning">
                          阅后即焚 {item.downloadCount}/{item.maxDownloads}
                        </span>
                      )}
                    </div>

                    {item.kind === 'text' && (
                      <div className="mt-2">
                        <pre
                          className={`whitespace-pre-wrap break-words font-sans hig-caption text-text-primary drop-text-preview p-2.5 ${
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
                            className="hig-btn mt-1"
                            data-variant="ghost"
                            data-size="sm"
                          >
                            {isExpanded ? '收起文本' : '展开全部文本'}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 hig-caption hig-tabular-nums">
                      <span>来自 {item.senderName}</span>
                      {item.kind === 'file' && <span>{formatBytes(item.size)}</span>}
                      {item.kind === 'file' && !isBurn && item.downloadCount > 0 && (
                        <span>已下载 {item.downloadCount} 次</span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopy(`code_${item.id}`, item.code)}
                        data-tooltip="点击复制取件码"
                        className="hig-mono text-accent-text hover:underline bg-transparent border-0 p-0 cursor-pointer inline-flex items-center gap-1"
                      >
                        {copiedId === `code_${item.id}` ? (
                          <span className="inline-flex items-center gap-0.5 text-success-text font-sans">
                            <Check className="w-3 h-3" />
                            已复制
                          </span>
                        ) : (
                          `#${item.code}`
                        )}
                      </button>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatCountdown(item.expiresAt, nowMs)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Left-aligned HIG Action Group (Verb + Object) */}
                <div className="hig-actions mt-3 pt-2.5 border-t border-border-subtle">
                  {item.kind === 'file' ? (
                    <>
                      <a
                        href={item.downloadUrl}
                        download={item.name}
                        className="hig-btn"
                        data-variant="secondary"
                        data-size="sm"
                      >
                        <Download className="w-3.5 h-3.5 text-accent-text" />
                        下载文件
                      </a>
                      <button
                        type="button"
                        onClick={() => onShowItemQr(item)}
                        className="hig-btn"
                        data-variant="ghost"
                        data-size="sm"
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        扫码下载
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCopy(item.id, item.textContent)}
                        className="hig-btn"
                        data-variant="secondary"
                        data-size="sm"
                      >
                        {copiedId === item.id ? (
                          <Check className="w-3.5 h-3.5 text-success-text" />
                        ) : (
                          <Copy className="w-3.5 h-3.5 text-accent-text" />
                        )}
                        {copiedId === item.id ? '已复制' : '复制文本'}
                      </button>
                      {urlInText && (
                        <a
                          href={urlInText}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hig-btn"
                          data-variant="ghost"
                          data-size="sm"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          打开链接
                        </a>
                      )}
                    </>
                  )}

                  {allowDelete && (
                    <button
                      type="button"
                      onClick={() => onRequestDelete(item)}
                      className="hig-btn text-destructive-text"
                      data-variant="ghost"
                      data-size="sm"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      销毁条目
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
