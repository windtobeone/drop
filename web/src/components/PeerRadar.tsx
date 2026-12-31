import React, { useRef, useState } from 'react';
import {
  Archive,
  Check,
  Edit3,
  FileUp,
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
  selectedPeerIds: string[];
  transferMode: TransferMode;
  onChangeMode: (mode: TransferMode) => void;
  onToggleSelectPeer: (peerId: string) => void;
  onSelectAllPeers: () => void;
  onClearSelection: () => void;
  onSendFilesToPeers: (peers: PeerInfo[], files: File[]) => void;
  onOpenTextToPeers: (peers: PeerInfo[]) => void;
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
  selectedPeerIds,
  transferMode,
  onChangeMode,
  onToggleSelectPeer,
  onSelectAllPeers,
  onClearSelection,
  onSendFilesToPeers,
  onOpenTextToPeers,
  onRenameSelf,
  onOpenLanQr,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedTargetsRef = useRef<PeerInfo[]>([]);
  const [dragTargetId, setDragTargetId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  const otherPeers = peers.filter((p) => p.id !== self?.id);
  const selectedSet = new Set(selectedPeerIds);
  const selectedPeers = otherPeers.filter((p) => selectedSet.has(p.id));
  const allSelected = otherPeers.length > 0 && selectedPeers.length === otherPeers.length;

  const pickFilesForTargets = (targets: PeerInfo[]) => {
    selectedTargetsRef.current = targets;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    const targets = selectedTargetsRef.current;
    if (targets.length > 0 && files.length > 0) {
      onSendFilesToPeers(targets, files);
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
    <>
      <section className="hig-card flex flex-col justify-between relative overflow-hidden min-h-[440px] lg:min-h-[580px]">
        {/* Subtle HIG radar rings */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
          <div className="relative w-[400px] h-[400px] sm:w-[480px] sm:h-[480px]">
            <span className="absolute inset-0 rounded-full drop-radar-ring animate-radar-1" />
            <span className="absolute inset-0 rounded-full drop-radar-ring animate-radar-2" />
            <span className="absolute inset-0 rounded-full drop-radar-ring animate-radar-3" />
          </div>
        </div>

        {/* Header & HIG Segmented Control */}
        <div className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="hig-section-title">在线设备雷达</h2>
            <p className="hig-caption mt-1">
              点选/拖拽发给单台设备，或勾选多台设备精准群发（未选设备不可见）
            </p>
          </div>

          <div
            className="hig-tabs-segmented self-start sm:self-auto"
            role="tablist"
            aria-label="定向发送模式"
          >
            <button
              type="button"
              role="tab"
              aria-selected={transferMode === 'pipe'}
              onClick={() => onChangeMode('pipe')}
              className="inline-flex items-center gap-1.5"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>零落盘直通</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={transferMode === 'temp'}
              onClick={() => onChangeMode('temp')}
              className="inline-flex items-center gap-1.5"
            >
              <Archive className="w-3.5 h-3.5" />
              <span>临时暂存发送</span>
            </button>
          </div>
        </div>

        {/* Mode Explanation Banner + Multi-select All Toggle */}
        <div className="relative z-10 mt-3 hig-banner items-center">
          <div className="flex items-center gap-2 hig-caption text-text-primary min-w-0">
            {transferMode === 'pipe' ? (
              <>
                <Zap className="w-4 h-4 text-accent-text shrink-0" />
                <span>直通模式：纯内存流实时透传，0 字节写盘；多选时自动并发独立直通互不阻塞</span>
              </>
            ) : (
              <>
                <Archive className="w-4 h-4 text-accent-text shrink-0" />
                <span>暂存模式：仅上传 1 份，严格仅所选设备可见，按右侧 TTL / 阅后即焚自动清理</span>
              </>
            )}
          </div>
          {otherPeers.length >= 2 && (
            <button
              type="button"
              onClick={allSelected ? onClearSelection : onSelectAllPeers}
              className="hig-btn shrink-0"
              data-variant="ghost"
              data-size="sm"
            >
              {allSelected ? '取消全选' : '全选设备'}
            </button>
          )}
        </div>

        {/* Discovered Peers Grid */}
        <div className="relative z-10 flex-1 flex items-center justify-center py-6">
          {otherPeers.length === 0 ? (
            <div className="text-center max-w-xs mx-auto">
              <div className="w-14 h-14 rounded-lg bg-accent-subtle text-accent-text flex items-center justify-center mx-auto mb-3">
                <QrCode className="w-7 h-7" />
              </div>
              <div className="hig-card-title">正在等待同一局域网的其他设备</div>
              <p className="hig-caption mt-1.5 leading-relaxed">
                在其他电脑或手机浏览器打开同一地址，设备会实时显示于此；也可直接投放到右侧房间暂存栏稍后领取。
              </p>
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={onOpenLanQr}
                  className="hig-btn"
                  data-variant="primary"
                  data-size="md"
                >
                  <QrCode className="w-4 h-4" />
                  显示加入二维码
                </button>
              </div>
            </div>
          ) : (
            <div className="w-full grid grid-cols-2 sm:grid-cols-3 gap-3">
              {otherPeers.map((peer) => {
                const isDragOver = dragTargetId === peer.id;
                const isSelected = selectedSet.has(peer.id);
                return (
                  <div
                    key={peer.id}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (selectedPeers.length > 0) {
                          onToggleSelectPeer(peer.id);
                        } else {
                          pickFilesForTargets([peer]);
                        }
                      }
                    }}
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
                        const targets =
                          isSelected && selectedPeers.length > 1 ? selectedPeers : [peer];
                        onSendFilesToPeers(targets, files);
                      }
                    }}
                    data-drag-over={isDragOver ? 'true' : undefined}
                    data-selected={isSelected ? 'true' : undefined}
                    onClick={() => {
                      if (selectedPeers.length > 0) {
                        onToggleSelectPeer(peer.id);
                      } else {
                        pickFilesForTargets([peer]);
                      }
                    }}
                    className="drop-peer-tile relative p-4 flex flex-col items-center text-center cursor-pointer"
                  >
                    {/* Top-left HIG Checkbox for multi-select broadcast */}
                    <div
                      className="absolute top-2.5 left-2.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => onToggleSelectPeer(peer.id)}
                        aria-label={`勾选 ${peer.displayName} 用于群发`}
                        data-tooltip={isSelected ? '取消勾选' : '勾选以多选群发'}
                        className="hig-checkbox"
                      />
                    </div>

                    <button
                      type="button"
                      aria-label={`向 ${peer.displayName} 发送纯文本`}
                      data-tooltip="发送纯文本给该设备"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenTextToPeers([peer]);
                      }}
                      className="hig-btn hig-btn-icon absolute top-2 right-2"
                      data-variant="ghost"
                      data-size="sm"
                    >
                      <MessageSquarePlus className="w-4 h-4" />
                    </button>

                    <div className="w-12 h-12 rounded-lg bg-accent text-text-on-accent flex items-center justify-center mb-2.5 shadow-xs mt-1">
                      <DeviceIcon type={peer.deviceType} className="w-6 h-6" />
                    </div>

                    <div className="hig-card-title truncate max-w-full">{peer.displayName}</div>
                    <div className="hig-caption truncate max-w-full mt-0.5">
                      {isDragOver
                        ? isSelected && selectedPeers.length > 1
                          ? `松手群发给已选 ${selectedPeers.length} 台`
                          : transferMode === 'pipe'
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
        <div className="relative z-10 pt-3 border-t border-border-subtle flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-md bg-bg-subtle text-accent-text flex items-center justify-center shrink-0">
              <DeviceIcon type={self?.deviceType || 'desktop'} className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="hig-caption">本机对外显示为</div>
              {editingName ? (
                <form onSubmit={commitName} className="flex items-center gap-2 mt-1">
                  <input
                    type="text"
                    autoFocus
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    maxLength={32}
                    aria-label="编辑本机昵称"
                    className="hig-input w-40"
                    data-size="sm"
                  />
                  <button
                    type="submit"
                    className="hig-btn"
                    data-variant="primary"
                    data-size="sm"
                  >
                    <Check className="w-3.5 h-3.5" />
                    保存昵称
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingName(false)}
                    className="hig-btn"
                    data-variant="secondary"
                    data-size="sm"
                  >
                    取消
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={startEditName}
                  className="inline-flex items-center gap-1.5 hig-card-title hover:text-accent-text transition-colors mt-0.5"
                  data-tooltip="点击修改本机显示昵称"
                >
                  <span className="truncate max-w-[160px] sm:max-w-[220px]">
                    {self?.displayName || '连接中…'}
                  </span>
                  <Edit3 className="w-3.5 h-3.5 text-text-tertiary shrink-0" />
                </button>
              )}
            </div>
          </div>
          <span className="hig-caption truncate">{self?.deviceLabel || ''}</span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple={transferMode === 'temp'}
          className="hidden"
          onChange={handleFilePicked}
        />
      </section>

      {/* HIG Floating Batch Action Bar (appears when >= 1 peer is selected) */}
      {selectedPeers.length > 0 && (
        <div
          className="hig-floating-bar hig-glass animate-float-in"
          role="region"
          aria-label="多设备定向群发操作栏"
        >
          <span className="hig-card-title hig-tabular-nums whitespace-nowrap">
            已选 {selectedPeers.length} 台设备
          </span>
          <div className="hig-actions">
            <button
              type="button"
              onClick={() => pickFilesForTargets(selectedPeers)}
              className="hig-btn"
              data-variant="primary"
              data-size="sm"
            >
              {transferMode === 'pipe' ? (
                <Zap className="w-3.5 h-3.5" />
              ) : (
                <FileUp className="w-3.5 h-3.5" />
              )}
              {transferMode === 'pipe' ? '直通发送文件' : '暂存发送文件'}
            </button>
            <button
              type="button"
              onClick={() => onOpenTextToPeers(selectedPeers)}
              className="hig-btn"
              data-variant="secondary"
              data-size="sm"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              群发纯文本
            </button>
            <button
              type="button"
              onClick={onClearSelection}
              className="hig-btn"
              data-variant="ghost"
              data-size="sm"
            >
              清空选择
            </button>
          </div>
        </div>
      )}
    </>
  );
};
