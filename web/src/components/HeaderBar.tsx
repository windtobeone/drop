import React, { useState } from 'react';
import {
  Check,
  Copy,
  DoorOpen,
  HardDrive,
  Moon,
  QrCode,
  Radio,
  Shuffle,
  Sun,
} from 'lucide-react';
import type { StorageUsage } from '../types/api';
import type { WSState } from '../lib/ws';
import type { ToastVariant } from './ToastStack';
import { formatBytes, generateRandomRoomCode } from '../lib/format';
import { copyTextSafe } from '../lib/clipboard';

interface HeaderBarProps {
  room: string;
  defaultRoom: string;
  wsState: WSState;
  storage: StorageUsage;
  peerCount: number;
  dark: boolean;
  onToggleTheme: () => void;
  onChangeRoom: (room: string) => void;
  onOpenLanQr: () => void;
  onNotify: (msg: string, variant?: ToastVariant) => void;
}

const ROOM_HINT = '输入 2–32 位字母、数字、连字符或下划线';

export const HeaderBar: React.FC<HeaderBarProps> = ({
  room,
  defaultRoom,
  wsState,
  storage,
  peerCount,
  dark,
  onToggleTheme,
  onChangeRoom,
  onOpenLanQr,
  onNotify,
}) => {
  const [roomMenuOpen, setRoomMenuOpen] = useState(false);
  const [roomInput, setRoomInput] = useState('');
  const [roomError, setRoomError] = useState('');
  const [copiedRoom, setCopiedRoom] = useState(false);

  const isLobby = room === defaultRoom;
  const usagePct =
    storage.max > 0 ? Math.min(100, Math.round((storage.used / storage.max) * 100)) : 0;

  const validateRoomCode = (raw: string): string => {
    const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    if (!raw.trim()) return '请输入要进入的房间码';
    if (cleaned.length < 2 || cleaned.length > 32) return ROOM_HINT;
    return '';
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateRoomCode(roomInput);
    if (err) {
      setRoomError(err);
      return;
    }
    const cleaned = roomInput.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    onChangeRoom(cleaned);
    setRoomInput('');
    setRoomError('');
    setRoomMenuOpen(false);
  };

  const handleCreatePrivateRoom = () => {
    const code = generateRandomRoomCode();
    onChangeRoom(code);
    setRoomError('');
    setRoomMenuOpen(false);
  };

  const handleCopyRoomLink = async () => {
    const url = new URL(window.location.href);
    if (isLobby) {
      url.searchParams.delete('room');
    } else {
      url.searchParams.set('room', room);
    }
    const ok = await copyTextSafe(url.toString());
    if (ok) {
      setCopiedRoom(true);
      onNotify('已复制当前房间访问链接', 'success');
      window.setTimeout(() => setCopiedRoom(false), 1800);
    } else {
      onNotify('无法写入剪贴板，请手动复制地址栏链接', 'destructive');
    }
  };

  return (
    <header className="hig-header hig-glass drop-fixed-header">
      <div className="w-full max-w-[1440px] mx-auto flex items-center justify-between gap-2 sm:gap-4">
        {/* Brand, Connection Status & Storage Quota */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
          <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-md bg-accent text-text-on-accent flex items-center justify-center shadow-xs shrink-0">
            <Radio className="w-4 h-4 sm:w-5 sm:h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="hig-section-title whitespace-nowrap">Drop</span>
              <span
                className="hig-badge hig-tabular-nums whitespace-nowrap shrink-0"
                data-variant={wsState === 'connected' ? 'success' : 'warning'}
              >
                {wsState === 'connected' ? (
                  <span>
                    {peerCount} <span className="hidden sm:inline">台</span>在线
                  </span>
                ) : (
                  '重连中'
                )}
              </span>
            </div>
            <div className="hidden sm:flex items-center gap-2 hig-caption hig-tabular-nums mt-0.5">
              <HardDrive className="w-3 h-3 shrink-0" />
              <span>
                已暂存 {formatBytes(storage.used)} / {formatBytes(storage.max)}
              </span>
              <div className="w-16 h-1.5 drop-progress-track">
                <div
                  className="h-full drop-progress-fill"
                  data-warn={usagePct >= 80 ? 'true' : undefined}
                  style={{ width: `${usagePct}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Center Room Switcher */}
        <div className="relative min-w-0 shrink">
          <button
            type="button"
            onClick={() => {
              setRoomMenuOpen((v) => !v);
              setRoomError('');
            }}
            className="hig-btn max-w-full px-2.5 sm:px-3"
            data-variant="secondary"
            data-size="md"
            aria-expanded={roomMenuOpen}
          >
            <DoorOpen className="w-4 h-4 shrink-0 text-accent-text" />
            <span className="max-w-[78px] sm:max-w-[180px] truncate">
              {isLobby ? '局域网大厅' : `房间 #${room}`}
            </span>
          </button>

          {roomMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setRoomMenuOpen(false)}
              />
              <div className="absolute right-0 sm:left-1/2 sm:-translate-x-1/2 mt-2 w-80 z-50 drop-popover p-4 animate-float-in">
                <div className="mb-3">
                  <div className="hig-card-title">房间与隔离切换</div>
                  <div className="hig-caption mt-0.5">
                    仅同一房间内的设备可互相发现与查看暂存
                  </div>
                </div>

                <form onSubmit={handleJoinRoom} noValidate>
                  <div className="hig-field">
                    <label htmlFor="roomCodeInput" className="hig-label">
                      自定义房间码
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="roomCodeInput"
                        type="text"
                        value={roomInput}
                        onChange={(e) => {
                          setRoomInput(e.target.value);
                          if (roomError) setRoomError(validateRoomCode(e.target.value));
                        }}
                        onBlur={() => {
                          if (roomInput.trim()) setRoomError(validateRoomCode(roomInput));
                        }}
                        aria-invalid={roomError ? 'true' : undefined}
                        placeholder="如 team-01"
                        maxLength={32}
                        className="hig-input flex-1"
                        data-size="md"
                      />
                      <button
                        type="submit"
                        className="hig-btn shrink-0"
                        data-variant="primary"
                        data-size="md"
                      >
                        进入房间
                      </button>
                    </div>
                    <div className="hig-field-msg" data-error={roomError ? 'true' : undefined}>
                      {roomError || ROOM_HINT}
                    </div>
                  </div>
                </form>

                <div className="hig-actions pt-1">
                  <button
                    type="button"
                    onClick={handleCreatePrivateRoom}
                    className="hig-btn"
                    data-variant="secondary"
                    data-size="sm"
                  >
                    <Shuffle className="w-3.5 h-3.5 text-accent-text" />
                    创建私密房间
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyRoomLink()}
                    className="hig-btn"
                    data-variant="secondary"
                    data-size="sm"
                  >
                    {copiedRoom ? (
                      <Check className="w-3.5 h-3.5 text-success-text" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    复制邀请链接
                  </button>
                  {!isLobby && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeRoom(defaultRoom);
                        setRoomMenuOpen(false);
                      }}
                      className="hig-btn"
                      data-variant="ghost"
                      data-size="sm"
                    >
                      返回局域网大厅
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Right Quick Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenLanQr}
            className="hig-btn px-2.5 md:px-3"
            data-variant="secondary"
            data-size="md"
            aria-label="显示扫码互联二维码"
            data-tooltip="手机扫码加入当前房间"
          >
            <QrCode className="w-4 h-4 text-accent-text" />
            <span className="hidden md:inline">扫码互联</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="hig-btn hig-btn-icon"
            data-variant="secondary"
            data-size="md"
            aria-label={dark ? '切换浅色模式' : '切换深色模式'}
            data-tooltip={dark ? '切换浅色模式' : '切换深色模式'}
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </header>
  );
};
