import React, { useRef, useState } from 'react';
import {
  Clock,
  FileUp,
  Flame,
  Globe,
  KeyRound,
  Lock,
  Search,
  Send,
  Type,
  UploadCloud,
} from 'lucide-react';
import { formatBytes, formatDurationLabel } from '../lib/format';

interface DropComposerProps {
  maxFileSize: number;
  ttlSeconds: number;
  maxTtlSeconds: number;
  maxDownloads: number;
  visibility: 'public' | 'code';
  onChangeTtl: (ttl: number) => void;
  onChangeMaxDownloads: (n: number) => void;
  onChangeVisibility: (v: 'public' | 'code') => void;
  onUploadRoomFiles: (files: File[], customCode?: string) => void;
  onSendRoomText: (content: string, customCode?: string) => Promise<void>;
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
const CUSTOM_CODE_HINT = '留空将自动生成 6 位随机码；自定义支持 4–8 位字母或数字';

export const DropComposer: React.FC<DropComposerProps> = ({
  maxFileSize,
  ttlSeconds,
  maxTtlSeconds,
  maxDownloads,
  visibility,
  onChangeTtl,
  onChangeMaxDownloads,
  onChangeVisibility,
  onUploadRoomFiles,
  onSendRoomText,
  onLookupCode,
}) => {
  const [tab, setTab] = useState<'file' | 'text'>('file');
  const [isDragging, setIsDragging] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [textError, setTextError] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [customCode, setCustomCode] = useState('');
  const [customCodeError, setCustomCodeError] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [searchingCode, setSearchingCode] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const customCodeRef = useRef<HTMLInputElement | null>(null);

  const validateCustomCode = (raw: string): string => {
    const trimmed = raw.trim().toUpperCase();
    if (!trimmed) return '';
    if (!/^[A-Z0-9]{4,8}$/.test(trimmed)) {
      return '自定义取件码需为 4–8 位英文字母或数字';
    }
    return '';
  };

  const handleFiles = (files: File[]) => {
    if (files.length === 0) return;
    if (visibility === 'code') {
      const codeErr = validateCustomCode(customCode);
      if (codeErr) {
        setCustomCodeError(codeErr);
        customCodeRef.current?.focus();
        return;
      }
      const codeToUse = files.length === 1 ? customCode.trim().toUpperCase() || undefined : undefined;
      onUploadRoomFiles(files, codeToUse);
      if (codeToUse) {
        setCustomCode('');
        setCustomCodeError('');
      }
      return;
    }
    onUploadRoomFiles(files);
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
    if (visibility === 'code') {
      const codeErr = validateCustomCode(customCode);
      if (codeErr) {
        setCustomCodeError(codeErr);
        customCodeRef.current?.focus();
        return;
      }
    }
    if (sendingText) return;
    setSendingText(true);
    try {
      const codeToUse =
        visibility === 'code' ? customCode.trim().toUpperCase() || undefined : undefined;
      await onSendRoomText(textDraft, codeToUse);
      setTextDraft('');
      setTextError('');
      if (codeToUse) {
        setCustomCode('');
        setCustomCodeError('');
      }
    } catch {
      // Error notification already shown by parent; preserve draft for retry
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

  const isPrivateCode = visibility === 'code';
  const effectiveMaxTtl = maxTtlSeconds > 0 ? maxTtlSeconds : 86400;
  const ttlOptions = (() => {
    const filtered = TTL_OPTIONS.filter((opt) => opt.value <= effectiveMaxTtl);
    const hasCurrent = filtered.some((opt) => opt.value === ttlSeconds);
    if (!hasCurrent && ttlSeconds > 0) {
      filtered.push({ label: formatDurationLabel(ttlSeconds), value: ttlSeconds });
      filtered.sort((a, b) => a.value - b.value);
    }
    return filtered.length > 0
      ? filtered
      : [{ label: formatDurationLabel(ttlSeconds || 1800), value: ttlSeconds || 1800 }];
  })();

  return (
    <section className="hig-card">
      {/* Top Bar: HIG Segmented Tabs + Compact Pickup Code Lookup */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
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
              placeholder="输入取件码"
              aria-label="输入取件码"
              maxLength={8}
              className="hig-input hig-mono pl-8 w-36 tracking-wider"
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

      {/* Visibility Mode Switcher: Room Public vs Private Pickup Locker */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="hig-tabs-segmented" role="tablist" aria-label="暂存可见范围">
          <button
            type="button"
            role="tab"
            aria-selected={!isPrivateCode}
            onClick={() => {
              onChangeVisibility('public');
              setCustomCodeError('');
            }}
            className="inline-flex items-center gap-1.5"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>房间公开共享</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isPrivateCode}
            onClick={() => onChangeVisibility('code')}
            className="inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5" />
            <span>凭码私密取件</span>
          </button>
        </div>

        <span className="hig-caption">
          {isPrivateCode
            ? '大厅他人不可见，必须凭取件码或扫码领取'
            : '当前房间内所有设备均可见，仅发件人可销毁'}
        </span>
      </div>

      {/* Optional Custom Pickup Code Field (Zero-CLS) in Private Code Mode */}
      {isPrivateCode && (
        <div className="hig-field mb-3">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="customPickupCodeInput" className="hig-label mb-0 whitespace-nowrap">
              自定义取件码（选填）
            </label>
            <input
              ref={customCodeRef}
              id="customPickupCodeInput"
              type="text"
              value={customCode}
              onChange={(e) => {
                const next = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
                setCustomCode(next);
                if (customCodeError) setCustomCodeError(validateCustomCode(next));
              }}
              onBlur={() => {
                if (customCode.trim()) setCustomCodeError(validateCustomCode(customCode));
              }}
              aria-invalid={customCodeError ? 'true' : undefined}
              placeholder="留空随机生成 6 位码"
              maxLength={8}
              className="hig-input hig-mono w-48 tracking-wider"
              data-size="sm"
            />
          </div>
          <div className="hig-field-msg" data-error={customCodeError ? 'true' : undefined}>
            {customCodeError || CUSTOM_CODE_HINT}
          </div>
        </div>
      )}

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
            {isPrivateCode ? <Lock className="w-5 h-5" /> : <UploadCloud className="w-6 h-6" />}
          </div>
          <div className="hig-card-title">
            {isPrivateCode
              ? '拖拽文件到此处，或点击放入私密取件柜'
              : '拖拽文件到此处，或点击公开投放至当前房间'}
          </div>
          <div className="hig-caption hig-tabular-nums mt-1">
            {isPrivateCode
              ? '大厅其他设备不可见，投放完成后自动生成专属取件码与二维码'
              : '支持多文件并发上传、Ctrl+V 粘贴截图或文本'}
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
              placeholder={
                isPrivateCode
                  ? '输入要私密寄存的文字或口令，发送后生成专属取件码…'
                  : '粘贴要互传的文字、网址、命令或代码片段…'
              }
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
              {isPrivateCode ? '生成私密取件码' : '发送文本'}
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
            {ttlOptions.map((opt) => (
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
