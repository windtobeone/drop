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
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { StorageUsage } from '../types/api';
import type { WSState } from '../lib/ws';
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
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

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
  const [copiedRoom, setCopiedRoom] = useState(false);

  const isLobby = room === defaultRoom;
  const usagePct = storage.max > 0 ? Math.min(100, Math.round((storage.used / storage.max) * 100)) : 0;

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomInput.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    if (cleaned.length < 2) {
      onNotify('房间码需为 2~32 位字母或数字', 'error');
      return;
    }
    onChangeRoom(cleaned);
    setRoomInput('');
    setRoomMenuOpen(false);
  };

  const handleCreatePrivateRoom = () => {
    const code = generateRandomRoomCode();
    onChangeRoom(code);
    setRoomMenuOpen(false);
    onNotify(`已创建并进入私密房间 #${code}`, 'success');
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
      onNotify('房间访问链接已复制', 'success');
      window.setTimeout(() => setCopiedRoom(false), 1800);
    } else {
      onNotify('复制失败，请手动复制地址栏链接', 'error');
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/70 dark:border-slate-800/80 bg-white/80 dark:bg-slate-950/80 backdrop-blur-xl">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        {/* Brand & Connection status */}
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Radio className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-base tracking-tight text-slate-900 dark:text-white">
                Drop
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  wsState === 'connected'
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                }`}
              >
                {wsState === 'connected' ? (
                  <>
                    <Wifi className="w-3 h-3" />
                    <span>{peerCount} 台在线</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="w-3 h-3" />
                    <span>重连中…</span>
                  </>
                )}
              </span>
            </div>
            <div className="hidden sm:flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              <HardDrive className="w-3 h-3" />
              <span>
                暂存 {formatBytes(storage.used)} / {formatBytes(storage.max)}
              </span>
              <div className="w-16 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    usagePct >= 80 ? 'bg-amber-500' : 'bg-brand-500'
                  }`}
                  style={{ width: `${usagePct}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Center Room Switcher */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setRoomMenuOpen((v) => !v)}
            className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-xl border text-sm font-medium transition-colors ${
              isLobby
                ? 'border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                : 'border-brand-300 dark:border-brand-500/40 bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 hover:bg-brand-100/80'
            }`}
          >
            <DoorOpen className="w-4 h-4 shrink-0" />
            <span className="max-w-[120px] sm:max-w-[180px] truncate">
              {isLobby ? '局域网大厅' : `房间 #${room}`}
            </span>
          </button>

          {roomMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setRoomMenuOpen(false)}
              />
              <div className="absolute right-0 sm:left-1/2 sm:-translate-x-1/2 mt-2 w-72 sm:w-80 z-50 rounded-2xl glass-panel p-4 animate-float-in">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      房间与隔离切换
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      同房间设备才可互相发现与查看暂存
                    </div>
                  </div>
                </div>

                <form onSubmit={handleJoinRoom} className="flex gap-2 mb-3">
                  <input
                    type="text"
                    value={roomInput}
                    onChange={(e) => setRoomInput(e.target.value)}
                    placeholder="输入房间码（字母/数字）"
                    maxLength={32}
                    className="flex-1 h-9 px-3 rounded-lg text-sm bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500/40"
                  />
                  <button
                    type="submit"
                    className="h-9 px-3 rounded-lg bg-brand-500 hover:bg-brand-600 text-white text-sm font-medium transition-colors"
                  >
                    进入
                  </button>
                </form>

                <div className="grid grid-cols-2 gap-2 mb-3">
                  <button
                    type="button"
                    onClick={handleCreatePrivateRoom}
                    className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Shuffle className="w-3.5 h-3.5 text-brand-500" />
                    随机私密房间
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyRoomLink}
                    className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    {copiedRoom ? (
                      <Check className="w-3.5 h-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    复制邀请链接
                  </button>
                </div>

                {!isLobby && (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeRoom(defaultRoom);
                      setRoomMenuOpen(false);
                    }}
                    className="w-full h-9 rounded-lg text-xs font-medium text-brand-600 dark:text-brand-400 bg-brand-50/70 dark:bg-brand-500/10 hover:bg-brand-100/70 dark:hover:bg-brand-500/20 transition-colors"
                  >
                    返回默认局域网大厅
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {/* Right Quick Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenLanQr}
            title="手机扫码加入当前房间"
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white/70 dark:bg-slate-900/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium text-slate-700 dark:text-slate-200 transition-colors"
          >
            <QrCode className="w-4 h-4 text-brand-500" />
            <span className="hidden md:inline">扫码互联</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            title={dark ? '切换浅色模式' : '切换暗色模式'}
            className="w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-white/70 dark:bg-slate-900/70 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 transition-colors"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>
    </header>
  );
};

