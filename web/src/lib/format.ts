import type { DeviceType } from '../types/api';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatCountdown(expiresAtISO: string, nowMs: number): string {
  const diff = Math.max(0, Math.floor((new Date(expiresAtISO).getTime() - nowMs) / 1000));
  if (diff <= 0) return '即将清理';
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (h > 0) return `${h}小时${m}分后过期`;
  if (m > 0) return `${m}分${String(s).padStart(2, '0')}秒后过期`;
  return `${s}秒后过期`;
}

export function formatDurationLabel(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) {
    return `${seconds / 3600} 小时`;
  }
  if (seconds >= 60 && seconds % 60 === 0) {
    return `${seconds / 60} 分钟`;
  }
  return `${seconds} 秒`;
}

export function detectLocalDeviceType(): DeviceType {
  const ua = navigator.userAgent.toLowerCase();
  if (/ipad|tablet/.test(ua)) return 'tablet';
  if (/iphone|android.*mobile|mobile/.test(ua)) return 'mobile';
  return 'desktop';
}

export function generateRandomRoomCode(): string {
  const chars = '23456789abcdefghjkmnpqrstuvwxyz';
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

const TRAILING_URL_PUNCTUATION = /[.,;:!?)\]）】》」』”’。，；！？]+$/;

export function extractFirstHttpUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"'`]+/i);
  if (!match) return null;
  const candidate = match[0].replace(TRAILING_URL_PUNCTUATION, '');
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname;
    if (!host || host === '.' || (!host.includes('.') && host !== 'localhost' && !host.includes(':'))) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
