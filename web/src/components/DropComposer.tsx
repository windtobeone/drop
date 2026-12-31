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
  { label: '阅后即焚 (1 次)', value: 1 },
  { label: '3 次后销毁', value: 3 },
];

const TEXT_HINT = '纯文本仅存内存不落盘，支持 Ctrl+Enter 快速发送，到期自动清理';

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
  const [textError, setTextError] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [searchingCode, setSearchingCode] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const handleFiles = (files: File[]) => {
    if (files.length > 0) {
      onUploadRoomFiles(files);
    }
  };

  const validateText = (val: string): string => {
    if (!val.trim()) return '请输入要发送的纯文本内容';
    return '';
  };

  const handleSubmitText = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const err = validateText(textDraft);
    if (err) {
      setTextError(err);
      textAreaRef.current?.focus();
      return;
    }
    if (sendingText) return;
    setSendingText(true);
    try {
      await onSendRoomText(textDraft);
      setTextDraft('');
      setTextError('');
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
    <section className="hig-card">
      {/* Top Bar: HIG Segmented Tabs + Compact Pickup Code Lookup */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="hig-tabs-segmented" role="tablist" aria-label="投放内容类型">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'file'}
            onClick={() => setTab('file')}
            className="inline-flex items-center gap-1.5"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>投放文件</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'text'}
            onClick={() => setTab('text')}
            className="inline-flex items-center gap-1.5"
          >
            <Type className="w-3.5 h-3.5" />
            <span>发送纯文本</span>
          </button>
        </div>

        <form onSubmit={handleCodeSubmit} className="flex items-center gap-2">
          <div className="relative">
            <KeyRound className="w-3.5 h-3.5 text-text-tertiary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
              placeholder="输入 6 位取件码"
              aria-label="输入 6 位取件码"
              maxLength={8}
              className="hig-input hig-mono pl-8 w-40 tracking-wider"
              data-size="sm"
            />
          </div>
          <button
            type="submit"
            disabled={!codeInput.trim()}
            aria-busy={searchingCode ? 'true' : undefined}
            className="hig-btn"
            data-variant="secondary"
            data-size="sm"
          >
            <Search className="w-3.5 h-3.5" />
            查找取件
          </button>
        </form>
      </div>

      {/* Main Composer Area */}
      {tab === 'file' ? (
        <div
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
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
          data-drag-over={isDragging ? 'true' : undefined}
          className="drop-zone px-4 py-6 text-center cursor-pointer"
        >
          <div className="w-11 h-11 rounded-md bg-accent-subtle text-accent-text flex items-center justify-center mx-auto mb-2.5">
            <UploadCloud className="w-6 h-6" />
          </div>
          <div className="hig-card-title">拖拽文件到此处，或点击选择文件投放至当前房间</div>
          <div className="hig-caption hig-tabular-nums mt-1">
            支持多文件并发上传、Ctrl+V 粘贴截图或文本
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
        <form onSubmit={handleSubmitText} noValidate>
          <div className="hig-field">
            <label htmlFor="roomTextInput" className="hig-label">
              纯文本内容
              <span className="hig-required" aria-hidden="true">
                *
              </span>
            </label>
            <textarea
              ref={textAreaRef}
              id="roomTextInput"
              rows={3}
              value={textDraft}
              onChange={(e) => {
                setTextDraft(e.target.value);
                if (textError) setTextError(validateText(e.target.value));
              }}
              onBlur={() => {
                if (textDraft.length > 0) setTextError(validateText(textDraft));
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  void handleSubmitText();
                }
              }}
              aria-invalid={textError ? 'true' : undefined}
              placeholder="粘贴要互传的文字、网址、命令或代码片段…"
              className="hig-textarea"
            />
            <div className="hig-field-msg" data-error={textError ? 'true' : undefined}>
              {textError || TEXT_HINT}
            </div>
          </div>

          <div className="hig-actions">
            <button
              type="submit"
              aria-busy={sendingText ? 'true' : undefined}
              className="hig-btn"
              data-variant="primary"
              data-size="md"
            >
              <Send className="w-4 h-4" />
              发送文本
            </button>
            <button
              type="button"
              disabled={!textDraft && !textError}
              onClick={() => {
                setTextDraft('');
                setTextError('');
              }}
              className="hig-btn"
              data-variant="secondary"
              data-size="md"
            >
              清空输入
            </button>
          </div>
        </form>
      )}

      {/* Auto-Cleanup Policy Bar (Custom .hig-select controls) */}
      <div className="mt-4 pt-3 border-t border-border-subtle flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="inline-flex items-center gap-2 hig-caption text-text-primary">
          <Clock className="w-3.5 h-3.5 text-text-tertiary shrink-0" />
          <span className="whitespace-nowrap">过期清理</span>
          <select
            value={ttlSeconds}
            onChange={(e) => onChangeTtl(Number(e.target.value))}
            className="hig-select w-28 hig-tabular-nums"
            data-size="sm"
          >
            {TTL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        {tab === 'file' && (
          <label className="inline-flex items-center gap-2 hig-caption text-text-primary">
            <Flame className="w-3.5 h-3.5 text-warning-text shrink-0" />
            <span className="whitespace-nowrap">销毁策略</span>
            <select
              value={maxDownloads}
              onChange={(e) => onChangeMaxDownloads(Number(e.target.value))}
              className="hig-select w-36 hig-tabular-nums"
              data-size="sm"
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
    </section>
  );
};
