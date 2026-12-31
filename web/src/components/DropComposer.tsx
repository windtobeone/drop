import React, { useRef, useState } from 'react';
import {
  Clock,
  FileUp,
  Flame,
  KeyRound,
  Search,
  Send,
  Type,
  UploadCloud,
} from 'lucide-react';
import { formatBytes } from '../lib/format';

interface DropComposerProps {
  maxFileSize: number;
  ttlSeconds: number;
  maxDownloads: number;
  onChangeTtl: (ttl: number) => void;
  onChangeMaxDownloads: (n: number) => void;
  onUploadRoomFiles: (files: File[]) => void;
  onSendRoomText: (content: string) => Promise<void>;
  onLookupCode: (code: string) => Promise<void>;
}

const TTL_OPTIONS = [
  { label: '10 分钟', value: 600 },
  { label: '30 分钟', value: 1800 },
  { label: '2 小时', value: 7200 },
  { label: '24 小时', value: 86400 },
];

const BURN_OPTIONS = [
  { label: '不限次下载', value: 0 },
  { label: '阅后即焚 (1次)', value: 1 },
  { label: '3 次后销毁', value: 3 },
];

export const DropComposer: React.FC<DropComposerProps> = ({
  maxFileSize,
  ttlSeconds,
  maxDownloads,
  onChangeTtl,
  onChangeMaxDownloads,
  onUploadRoomFiles,
  onSendRoomText,
  onLookupCode,
}) => {
  const [tab, setTab] = useState<'file' | 'text'>('file');
  const [isDragging, setIsDragging] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [searchingCode, setSearchingCode] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleFiles = (files: File[]) => {
    if (files.length > 0) {
      onUploadRoomFiles(files);
    }
  };

  const handleSubmitText = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!textDraft.trim() || sendingText) return;
    setSendingText(true);
    try {
      await onSendRoomText(textDraft);
      setTextDraft('');
    } finally {
      setSendingText(false);
    }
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

  return (
    <div className="glass-panel rounded-3xl p-4 sm:p-5">
      {/* Top Bar: Mode Tabs + Pickup Code Input */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3.5">
        <div className="inline-flex p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80">
          <button
            type="button"
            onClick={() => setTab('file')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              tab === 'file'
                ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-brand-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <FileUp className="w-3.5 h-3.5" />
            投放文件
          </button>
          <button
            type="button"
            onClick={() => setTab('text')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              tab === 'text'
                ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-brand-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Type className="w-3.5 h-3.5" />
            发送纯文本
          </button>
        </div>

        <form onSubmit={handleCodeSubmit} className="flex items-center gap-1.5">
          <div className="relative">
            <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
              placeholder="输入 6 位取件码"
              maxLength={8}
              className="h-8 pl-8 pr-2.5 w-36 rounded-lg text-xs font-mono tracking-wider bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500/40"
            />
          </div>
          <button
            type="submit"
            disabled={!codeInput.trim() || searchingCode}
            className="h-8 px-2.5 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 dark:hover:bg-slate-600 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1 transition-colors"
          >
            <Search className="w-3.5 h-3.5" />
            取件
          </button>
        </form>
      </div>

      {/* Main Composer Body */}
      {tab === 'file' ? (
        <div
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
              setIsDragging(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handleFiles(Array.from(e.dataTransfer.files || []));
          }}
          className={`rounded-2xl border-2 border-dashed px-4 py-6 text-center cursor-pointer transition-all ${
            isDragging
              ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-500/15'
              : 'border-slate-200 dark:border-slate-700/80 hover:border-brand-400 dark:hover:border-brand-500/60 bg-slate-50/60 dark:bg-slate-900/40'
          }`}
        >
          <div className="w-11 h-11 rounded-2xl bg-brand-500/10 text-brand-500 flex items-center justify-center mx-auto mb-2.5">
            <UploadCloud className="w-6 h-6" />
          </div>
          <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
            拖拽文件到此处，或点击选择文件投放至当前房间
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            支持多文件并发、Ctrl+V 粘贴截图/文本
            {maxFileSize > 0 ? ` · 单文件上限 ${formatBytes(maxFileSize)}` : ''}
          </div>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              handleFiles(e.target.files ? Array.from(e.target.files) : []);
              e.target.value = '';
            }}
          />
        </div>
      ) : (
        <form onSubmit={handleSubmitText} className="space-y-2.5">
          <textarea
            rows={3}
            value={textDraft}
            onChange={(e) => setTextDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                void handleSubmitText();
              }
            }}
            placeholder="粘贴要互传的文字、网址、命令或代码片段…（Ctrl+Enter 快速发送）"
            className="w-full rounded-2xl p-3.5 text-sm bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/80 focus:outline-none focus:ring-2 focus:ring-brand-500/40 resize-none"
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-400">
              纯文本仅存内存不落盘，到期自动销毁
            </span>
            <button
              type="submit"
              disabled={!textDraft.trim() || sendingText}
              className="h-9 px-4 rounded-xl bg-brand-500 hover:bg-brand-600 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              {sendingText ? '发送中…' : '发送到房间'}
            </button>
          </div>
        </form>
      )}

      {/* Auto-Cleanup Policy Row */}
      <div className="mt-3.5 pt-3 border-t border-slate-200/70 dark:border-slate-800/80 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
          <Clock className="w-3.5 h-3.5 text-slate-400" />
          <span>过期清理</span>
          <select
            value={ttlSeconds}
            onChange={(e) => onChangeTtl(Number(e.target.value))}
            className="h-7 px-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium focus:outline-none"
          >
            {TTL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        {tab === 'file' && (
          <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
            <Flame className="w-3.5 h-3.5 text-amber-500" />
            <span>销毁策略</span>
            <select
              value={maxDownloads}
              onChange={(e) => onChangeMaxDownloads(Number(e.target.value))}
              className="h-7 px-2 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-medium focus:outline-none"
            >
              {BURN_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  );
};

