import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Check,
  CheckSquare,
  Edit3,
  FileUp,
  FolderOpen,
  Image,
  Laptop,
  MessageSquarePlus,
  QrCode,
  Smartphone,
  Tablet,
  Zap,
} from 'lucide-react';
import type { DeviceType, PeerInfo, TransferMode } from '../types/api';
import { HigDialog } from './HigDialog';

interface PeerRadarProps {
  self: PeerInfo | null;
  peers: PeerInfo[];
  selectedPeerIds: string[];
  transferMode: TransferMode;
  isMobileDevice: boolean;
  onChangeMode: (mode: TransferMode) => void;
  onToggleSelectPeer: (peerId: string) => void;
  onSetSelectedPeerIds: (peerIds: string[]) => void;
  onSelectAllPeers: () => void;
  onClearSelection: () => void;
  onSendFilesToPeers: (peers: PeerInfo[], files: File[]) => void;
  onOpenTextToPeers: (peers: PeerInfo[]) => void;
  onRenameSelf: (name: string) => void;
  onOpenLanQr: () => void;
}

interface MarqueeBox {
  left: number;
  top: number;
  width: number;
  height: number;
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
  isMobileDevice,
  onChangeMode,
  onToggleSelectPeer,
  onSetSelectedPeerIds,
  onSelectAllPeers,
  onClearSelection,
  onSendFilesToPeers,
  onOpenTextToPeers,
  onRenameSelf,
  onOpenLanQr,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const selectedTargetsRef = useRef<PeerInfo[]>([]);
  const radarSectionRef = useRef<HTMLElement | null>(null);
  const peerCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const suppressNextClickRef = useRef(false);
  const cleanupMarqueeRef = useRef<(() => void) | null>(null);

  const [dragTargetId, setDragTargetId] = useState<string | null>(null);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [marqueeBox, setMarqueeBox] = useState<MarqueeBox | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [pickerDialogTargets, setPickerDialogTargets] = useState<PeerInfo[] | null>(null);

  const otherPeers = peers.filter((p) => p.id !== self?.id);
  const selectedSet = new Set(selectedPeerIds);
  const selectedPeers = otherPeers.filter((p) => selectedSet.has(p.id));
  const allSelected = otherPeers.length > 0 && selectedPeers.length === otherPeers.length;

  // Keep latest values in refs for global mousemove/mouseup marquee listeners
  const selectedIdsRef = useRef<string[]>(selectedPeerIds);
  selectedIdsRef.current = selectedPeerIds;
  const onSetSelectedRef = useRef(onSetSelectedPeerIds);
  onSetSelectedRef.current = onSetSelectedPeerIds;

  // Clean up any active global marquee listeners on unmount.
  useEffect(() => {
    return () => {
      cleanupMarqueeRef.current?.();
      cleanupMarqueeRef.current = null;
    };
  }, []);

  // Auto-exit multi-select mode when room drops to <= 1 other peer
  useEffect(() => {
    if (otherPeers.length < 2 && multiSelectMode) {
      setMultiSelectMode(false);
    }
  }, [otherPeers.length, multiSelectMode]);

  const openNativePicker = (targets: PeerInfo[], kind: 'media' | 'all') => {
    selectedTargetsRef.current = targets;
    setPickerDialogTargets(null);
    const input = kind === 'media' ? mediaInputRef.current : fileInputRef.current;
    if (input) {
      input.value = '';
      input.click();
    }
  };

  const pickFilesForTargets = (targets: PeerInfo[]) => {
    if (isMobileDevice) {
      setPickerDialogTargets(targets);
      return;
    }
    openNativePicker(targets, 'all');
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    const targets = selectedTargetsRef.current;
    if (targets.length > 0 && files.length > 0) {
      onSendFilesToPeers(targets, files);
      setMultiSelectMode(false);
    }
  };

  const handleClearAll = () => {
    setMultiSelectMode(false);
    onClearSelection();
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

  // Rubber-band / Marquee mouse drag selection inside radar area
  const handleRadarMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || otherPeers.length === 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, input, textarea, select, a, form, [data-no-marquee="true"]'
      )
    ) {
      return;
    }

    const section = radarSectionRef.current;
    if (!section) return;

    // Tear down any previous marquee listeners before starting a new drag.
    cleanupMarqueeRef.current?.();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSelection = additive ? [...selectedIdsRef.current] : [];
    let isDraggingMarquee = false;

    const finishMarquee = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', finishMarquee);
      window.removeEventListener('blur', finishMarquee);
      cleanupMarqueeRef.current = null;
      if (isDraggingMarquee) {
        isDraggingMarquee = false;
        setMarqueeBox(null);
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 80);
      }
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      // Abort stuck drag if primary mouse button was released outside the window.
      if ((moveEvent.buttons & 1) === 0) {
        finishMarquee();
        return;
      }

      const dx = moveEvent.clientX - startClientX;
      const dy = moveEvent.clientY - startClientY;

      if (!isDraggingMarquee) {
        if (Math.hypot(dx, dy) < 6) return;
        isDraggingMarquee = true;
        window.getSelection()?.removeAllRanges();
      }

      const secRect = section.getBoundingClientRect();
      const clampedX = Math.max(secRect.left, Math.min(secRect.right, moveEvent.clientX));
      const clampedY = Math.max(secRect.top, Math.min(secRect.bottom, moveEvent.clientY));

      const leftClient = Math.min(startClientX, clampedX);
      const rightClient = Math.max(startClientX, clampedX);
      const topClient = Math.min(startClientY, clampedY);
      const bottomClient = Math.max(startClientY, clampedY);

      setMarqueeBox({
        left: leftClient - secRect.left,
        top: topClient - secRect.top,
        width: rightClient - leftClient,
        height: bottomClient - topClient,
      });

      const hits = new Set<string>(baseSelection);
      peerCardRefs.current.forEach((cardEl, peerId) => {
        const r = cardEl.getBoundingClientRect();
        const intersects = !(
          r.right < leftClient ||
          r.left > rightClient ||
          r.bottom < topClient ||
          r.top > bottomClient
        );
        if (intersects) {
          hits.add(peerId);
        }
      });

      onSetSelectedRef.current(Array.from(hits));
    };

    cleanupMarqueeRef.current = finishMarquee;
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', finishMarquee);
    window.addEventListener('blur', finishMarquee);
  };

  const isSelectionActive = multiSelectMode || selectedPeers.length > 0;

  return (
    <>
      <section
        ref={radarSectionRef}
        onMouseDown={handleRadarMouseDown}
        className={`hig-card flex-1 flex flex-col justify-between relative overflow-hidden min-h-[420px] lg:min-h-[520px] ${
          marqueeBox ? 'drop-radar-selecting' : ''
        }`}
      >
        {/* Subtle HIG radar rings (isolated paint/layout layer) */}
        <div className="drop-radar-stage pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
          <div className="relative w-[400px] h-[400px] sm:w-[480px] sm:h-[480px]">
            <span className="absolute inset-0 rounded-full drop-radar-ring animate-radar-1" />
            <span className="absolute inset-0 rounded-full drop-radar-ring animate-radar-2" />
            <span className="absolute inset-0 rounded-full drop-radar-ring animate-radar-3" />
          </div>
        </div>

        {/* Live Mouse Marquee Selection Overlay */}
        {marqueeBox && (
          <div
            className="drop-marquee-box"
            aria-hidden="true"
            style={{
              left: `${marqueeBox.left}px`,
              top: `${marqueeBox.top}px`,
              width: `${marqueeBox.width}px`,
              height: `${marqueeBox.height}px`,
            }}
          />
        )}

        {/* Header & HIG Segmented Control */}
        <div
          data-no-marquee="true"
          className="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div>
            <h2 className="hig-section-title">在线设备雷达</h2>
            <p className="hig-caption mt-1">
              {isSelectionActive
                ? '多选模式中：点击卡片或鼠标拖拽框选设备，底部可一键精准群发'
                : '点选/拖拽发给单台设备，或直接按住鼠标左键拉框圈选多台设备群发'}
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

        {/* Concise Informational Mode Strip */}
        <div
          data-no-marquee="true"
          className="relative z-10 mt-3 hig-banner py-2 px-3 items-center"
        >
          <div className="flex items-center gap-2 hig-caption text-text-primary min-w-0">
            {transferMode === 'pipe' ? (
              <>
                <Zap className="w-3.5 h-3.5 text-accent-text shrink-0" />
                <span>
                  直通模式：内存流直通不留盘，发往手机 &gt;200MB 自动转阅后即焚
                </span>
              </>
            ) : (
              <>
                <Archive className="w-3.5 h-3.5 text-accent-text shrink-0" />
                <span>暂存模式：仅存 1 份且仅所选设备可见，按右侧策略自动清理</span>
              </>
            )}
          </div>
        </div>

        {/* Dedicated Multi-Select Toolbar (Decoupled from Info Banner) */}
        {otherPeers.length >= 2 && (
          <div
            data-no-marquee="true"
            className="relative z-10 mt-3 flex items-center justify-between gap-2"
          >
            <span className="hig-caption hig-tabular-nums">
              {selectedPeers.length > 0
                ? `已选 ${selectedPeers.length} / ${otherPeers.length} 台设备`
                : `当前房间发现 ${otherPeers.length} 台其他设备`}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (multiSelectMode) {
                    handleClearAll();
                  } else {
                    setMultiSelectMode(true);
                  }
                }}
                className="hig-btn"
                data-variant={multiSelectMode ? 'secondary' : 'ghost'}
                data-size="sm"
              >
                <CheckSquare className="w-3.5 h-3.5 text-accent-text" />
                {multiSelectMode ? '退出多选' : '多选设备'}
              </button>
              <button
                type="button"
                onClick={allSelected ? handleClearAll : onSelectAllPeers}
                className="hig-btn"
                data-variant="ghost"
                data-size="sm"
              >
                {allSelected ? '取消全选' : '全选设备'}
              </button>
            </div>
          </div>
        )}

        {/* Discovered Peers Grid */}
        <div className="relative z-10 flex-1 flex items-center justify-center py-6">
          {otherPeers.length === 0 ? (
            <div data-no-marquee="true" className="text-center max-w-xs mx-auto">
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
                    ref={(el) => {
                      if (el) peerCardRefs.current.set(peer.id, el);
                      else peerCardRefs.current.delete(peer.id);
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (isSelectionActive) {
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
                        setMultiSelectMode(false);
                      }
                    }}
                    data-drag-over={isDragOver ? 'true' : undefined}
                    data-selected={isSelected ? 'true' : undefined}
                    onClick={(e) => {
                      if (suppressNextClickRef.current) return;
                      if (isSelectionActive || e.ctrlKey || e.metaKey || e.shiftKey) {
                        onToggleSelectPeer(peer.id);
                      } else {
                        pickFilesForTargets([peer]);
                      }
                    }}
                    className="drop-peer-tile relative p-4 flex flex-col items-center text-center cursor-pointer"
                  >
                    {/* Enlarged 36x36px (44x44px touch) checkbox hit area */}
                    <div
                      data-no-marquee="true"
                      className="drop-checkbox-hit"
                      data-tooltip={isSelected ? '取消勾选' : '勾选以多选群发'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelectPeer(peer.id);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        tabIndex={-1}
                        aria-label={`勾选 ${peer.displayName} 用于群发`}
                        className="hig-checkbox pointer-events-none"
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
                      className="hig-btn hig-btn-icon absolute top-1.5 right-1.5"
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
                        : isSelectionActive
                          ? isSelected
                            ? '已选中 · 点击取消'
                            : '点击勾选加入群发'
                          : peer.deviceLabel}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Self Identity Bar */}
        <div
          data-no-marquee="true"
          className="relative z-10 pt-3 border-t border-border-subtle flex items-center justify-between gap-3"
        >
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
          multiple
          className="hidden"
          onChange={handleFilePicked}
        />
        <input
          ref={mediaInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={handleFilePicked}
        />
      </section>

      {/* Mobile Dual-Picker Action Dialog (Photo/Video Gallery vs All Files) */}
      <HigDialog
        open={Boolean(pickerDialogTargets && pickerDialogTargets.length > 0)}
        title={
          pickerDialogTargets && pickerDialogTargets.length > 1
            ? `群发给 ${pickerDialogTargets[0].displayName} 等 ${pickerDialogTargets.length} 台设备`
            : pickerDialogTargets && pickerDialogTargets.length === 1
              ? `发送给 ${pickerDialogTargets[0].displayName}`
              : '选择发送内容'
        }
        subtitle={
          transferMode === 'pipe'
            ? '零落盘直通：内存流实时传，服务器不留存'
            : '临时暂存发送：仅所选设备可见，按策略自动清理'
        }
        size="alert"
        closeOnBackdrop={true}
        onClose={() => setPickerDialogTargets(null)}
        footer={
          <button
            type="button"
            onClick={() => setPickerDialogTargets(null)}
            className="hig-btn"
            data-variant="secondary"
            data-size="md"
          >
            取消
          </button>
        }
      >
        {pickerDialogTargets && (
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => openNativePicker(pickerDialogTargets, 'media')}
              className="hig-btn w-full justify-start px-3.5"
              data-variant="primary"
              data-size="lg"
            >
              <Image className="w-4 h-4 shrink-0" />
              <span>选择相册 / 视频</span>
            </button>
            <button
              type="button"
              onClick={() => openNativePicker(pickerDialogTargets, 'all')}
              className="hig-btn w-full justify-start px-3.5"
              data-variant="secondary"
              data-size="lg"
            >
              <FolderOpen className="w-4 h-4 shrink-0 text-accent-text" />
              <span>选择所有文件（文档 / 压缩包）</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const targets = pickerDialogTargets;
                setPickerDialogTargets(null);
                setMultiSelectMode(false);
                onOpenTextToPeers(targets);
              }}
              className="hig-btn w-full justify-start px-3.5"
              data-variant="secondary"
              data-size="lg"
            >
              <MessageSquarePlus className="w-4 h-4 shrink-0 text-accent-text" />
              <span>发送纯文本</span>
            </button>
          </div>
        )}
      </HigDialog>

      {/* HIG Floating Batch Action Bar (appears when >= 1 peer is selected) */}
      {selectedPeers.length > 0 && (
        <div
          className="hig-floating-bar hig-glass drop-floating-bar"
          role="region"
          aria-label="多设备定向群发操作栏"
        >
          <div className="flex items-center justify-between gap-3 sm:contents">
            <span className="hig-card-title hig-tabular-nums whitespace-nowrap">
              已选 {selectedPeers.length} 台设备
            </span>
            <button
              type="button"
              onClick={handleClearAll}
              className="hig-btn sm:order-last shrink-0"
              data-variant="ghost"
              data-size="sm"
            >
              清空选择
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
            <button
              type="button"
              onClick={() => pickFilesForTargets(selectedPeers)}
              className="hig-btn w-full sm:w-auto"
              data-variant="primary"
              data-size="sm"
            >
              {transferMode === 'pipe' ? (
                <Zap className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <FileUp className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">
                {transferMode === 'pipe' ? '直通发送文件' : '暂存发送文件'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenTextToPeers(selectedPeers);
                setMultiSelectMode(false);
              }}
              className="hig-btn w-full sm:w-auto"
              data-variant="secondary"
              data-size="sm"
            >
              <MessageSquarePlus className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">群发纯文本</span>
            </button>
          </div>
        </div>
      )}
    </>
  );
};
