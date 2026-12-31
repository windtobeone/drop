import React, { useRef, useState } from 'react';
import {
  Archive,
  Check,
  Edit3,
  Laptop,
  MessageSquarePlus,
  QrCode,
  Smartphone,
  Tablet,
  Zap,
} from 'lucide-react';
import type { DeviceType, PeerInfo, TransferMode } from '../types/api';

interface PeerRadarProps {
  self: PeerInfo | null;
  peers: PeerInfo[];
  transferMode: TransferMode;
  onChangeMode: (mode: TransferMode) => void;
  onSendFilesToPeer: (peer: PeerInfo, files: File[]) => void;
  onOpenTextToPeer: (peer: PeerInfo) => void;
  onRenameSelf: (name: string) => void;
  onOpenLanQr: () => void;
}

function DeviceIcon({ type, className }: { type: DeviceType; className?: string }) {
  if (type === 'mobile') return <Smartphone className={className} />;
  if (type === 'tablet') return <Tablet className={className} />;
  return <Laptop className={className} />;
}

export const PeerRadar: React.FC<PeerRadarProps> = ({
  self,
  peers,
  transferMode,
  onChangeMode,
  onSendFilesToPeer,
  onOpenTextToPeer,
  onRenameSelf,
  onOpenLanQr,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedPeerRef = useRef<PeerInfo | null>(null);
  const [dragTargetId, setDragTargetId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  const otherPeers = peers.filter((p) => p.id !== self?.id);

  const handleClickPeer = (peer: PeerInfo) => {
    selectedPeerRef.current = peer;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    const target = selectedPeerRef.current;
    if (target && files.length > 0) {
      onSendFilesToPeer(target, files);
    }
  };

  const startEditName = () => {
    if (!self) return;
    setNameDraft(self.displayName);
    setEditingName(true);
  };

  const commitName = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = nameDraft.trim();
    if (trimmed && self && trimmed !== self.displayName) {
      onRenameSelf(trimmed);
    }
    setEditingName(false);
  };

  return (
    <section className="glass-panel rounded-3xl p-5 sm:p-6 flex flex-col justify-between relative overflow-hidden min-h-[420px] lg:min-h-[560px]">
      {/* Subtle animated radar waves */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
        <div className="relative w-[420px] h-[420px] sm:w-[520px] sm:h-[520px]">
          <span className="absolute inset-0 rounded-full border border-brand-500/20 dark:border-brand-400/20 animate-radar-1" />
          <span className="absolute inset-0 rounded-full border border-brand-500/20 dark:border-brand-400/20 animate-radar-2" />
          <span className="absolute inset-0 rounded-full border border-brand-500/20 dark:border-brand-400/20 animate-radar-3" />
        </div>
      </div>

      {/* Header & Dual-Mode Switch */}
      <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            在线设备雷达
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            点击设备选文件，或直接将文件拖拽到设备气泡上发送
          </p>
        </div>

        <div
          className="inline-flex p-1 rounded-xl bg-slate-100/90 dark:bg-slate-800/90 border border-slate-200/80 dark:border-slate-700/80 self-start sm:self-auto"
          role="group"
          aria-label="定向发送模式"
        >
          <button
            type="button"
            onClick={() => onChangeMode('pipe')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              transferMode === 'pipe'
                ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-brand-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            零落盘直通
          </button>
          <button
            type="button"
            onClick={() => onChangeMode('temp')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              transferMode === 'temp'
                ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-brand-400 shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Archive className="w-3.5 h-3.5" />
            临时暂存发送
          </button>
        </div>
      </div>

      {/* Mode Hint Banner */}
      <div className="relative z-10 mt-3 text-[11px] px-3 py-1.5 rounded-xl bg-brand-50/70 dark:bg-brand-500/10 text-brand-700 dark:text-brand-300 border border-brand-200/60 dark:border-brand-500/20 inline-flex items-center gap-1.5 self-start">
        {transferMode === 'pipe' ? (
          <>
            <Zap className="w-3.5 h-3.5 shrink-0" />
            <span>直通模式：纯内存流实时透传，0 字节写盘，双方在线即刻高速对传</span>
          </>
        ) : (
          <>
            <Archive className="w-3.5 h-3.5 shrink-0" />
            <span>暂存模式：定向推给对方并按右侧 TTL/阅后即焚自动清理，支持断点续传</span>
          </>
        )}
      </div>

      {/* Discovered Peers Grid */}
      <div className="relative z-10 flex-1 flex items-center justify-center py-6">
        {otherPeers.length === 0 ? (
          <div className="text-center max-w-xs mx-auto">
            <div className="w-16 h-16 rounded-2xl bg-brand-500/10 text-brand-500 flex items-center justify-center mx-auto mb-3">
              <QrCode className="w-8 h-8" />
            </div>
            <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
              正在等待同一局域网的其他设备…
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
              在其他电脑或手机浏览器打开同一地址，设备会立刻出现在这里；也可以直接投放到右侧公共暂存栏稍后领取。
            </p>
            <button
              type="button"
              onClick={onOpenLanQr}
              className="mt-4 inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-xs font-medium shadow-sm transition-colors"
            >
              <QrCode className="w-3.5 h-3.5" />
              显示扫码加入二维码
            </button>
          </div>
        ) : (
          <div className="w-full grid grid-cols-2 sm:grid-cols-3 gap-4">
            {otherPeers.map((peer) => {
              const isDragOver = dragTargetId === peer.id;
              return (
                <div
                  key={peer.id}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    if (dragTargetId !== peer.id) setDragTargetId(peer.id);
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDragTargetId((prev) => (prev === peer.id ? null : prev));
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragTargetId(null);
                    const files = Array.from(e.dataTransfer.files || []);
                    if (files.length > 0) {
                      onSendFilesToPeer(peer, files);
                    }
                  }}
                  className={`group relative rounded-2xl p-4 flex flex-col items-center text-center transition-all duration-200 cursor-pointer border ${
                    isDragOver
                      ? 'scale-[1.04] border-brand-500 bg-brand-50/90 dark:bg-brand-500/20 shadow-lg shadow-brand-500/15'
                      : 'border-slate-200/80 dark:border-slate-700/80 bg-white/85 dark:bg-slate-900/80 hover:border-brand-400 dark:hover:border-brand-500/70 hover:shadow-md'
                  }`}
                  onClick={() => handleClickPeer(peer)}
                >
                  <button
                    type="button"
                    title="给此设备发纯文本"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTextToPeer(peer);
                    }}
                    className="absolute top-2.5 right-2.5 w-7 h-7 rounded-lg bg-slate-100/90 dark:bg-slate-800/90 text-slate-500 hover:text-brand-600 dark:hover:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/20 flex items-center justify-center transition-colors"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                  </button>

                  <div
                    className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-2.5 transition-transform duration-200 ${
                      isDragOver
                        ? 'bg-brand-500 text-white scale-110'
                        : 'bg-gradient-to-br from-brand-500 to-brand-600 text-white group-hover:scale-105 shadow-sm'
                    }`}
                  >
                    <DeviceIcon type={peer.deviceType} className="w-7 h-7" />
                  </div>

                  <div className="text-sm font-semibold text-slate-900 dark:text-white truncate max-w-full">
                    {peer.displayName}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-full mt-0.5">
                    {isDragOver
                      ? transferMode === 'pipe'
                        ? '松手直通发送'
                        : '松手暂存发送'
                      : peer.deviceLabel}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Self Identity Bar */}
      <div className="relative z-10 pt-3 border-t border-slate-200/70 dark:border-slate-800/80 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-brand-500 flex items-center justify-center shrink-0">
            <DeviceIcon type={self?.deviceType || 'desktop'} className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              本机对外显示为
            </div>
            {editingName ? (
              <form onSubmit={commitName} className="flex items-center gap-1.5 mt-0.5">
                <input
                  type="text"
                  autoFocus
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={() => commitName()}
                  maxLength={32}
                  className="h-7 px-2 rounded-md text-xs font-medium bg-white dark:bg-slate-800 border border-brand-400 focus:outline-none w-36"
                />
                <button
                  type="submit"
                  className="w-6 h-6 rounded-md bg-brand-500 text-white flex items-center justify-center"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={startEditName}
                className="group inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white hover:text-brand-600 dark:hover:text-brand-400 transition-colors"
              >
                <span className="truncate max-w-[160px] sm:max-w-[220px]">
                  {self?.displayName || '连接中…'}
                </span>
                <Edit3 className="w-3.5 h-3.5 text-slate-400 group-hover:text-brand-500 shrink-0" />
              </button>
            )}
          </div>
        </div>
        <span className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
          {self?.deviceLabel || ''}
        </span>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple={transferMode === 'temp'}
        className="hidden"
        onChange={handleFilePicked}
      />
    </section>
  );
};

