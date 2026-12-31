import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, X } from 'lucide-react';
import { copyTextSafe } from '../lib/clipboard';

interface QrModalProps {
  open: boolean;
  title: string;
  subtitle: string;
  urls: string[];
  badge?: string;
  onClose: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const QrModal: React.FC<QrModalProps> = ({
  open,
  title,
  subtitle,
  urls,
  badge,
  onClose,
  onNotify,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [dataUrl, setDataUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const activeUrl = urls[selectedIdx] || urls[0] || '';

  useEffect(() => {
    setSelectedIdx(0);
  }, [open, urls.join('|')]);

  useEffect(() => {
    if (!open || !activeUrl) return;
    let alive = true;
    QRCode.toDataURL(activeUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((img) => {
        if (alive) setDataUrl(img);
      })
      .catch(() => {
        if (alive) setDataUrl('');
      });
    return () => {
      alive = false;
    };
  }, [open, activeUrl]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!activeUrl) return;
    const ok = await copyTextSafe(activeUrl);
    if (ok) {
      setCopied(true);
      onNotify('链接已复制', 'success');
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      onNotify('复制失败，请长按链接手动复制', 'error');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-3xl glass-panel p-6 animate-float-in text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between text-left mb-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">{title}</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="inline-flex p-3 rounded-2xl bg-white shadow-inner border border-slate-200/80">
          {dataUrl ? (
            <img src={dataUrl} alt="QR Code" className="w-52 h-52 rounded-lg" />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center text-xs text-slate-400">
              生成中…
            </div>
          )}
        </div>

        {badge && (
          <div className="mt-3">
            <span className="inline-block px-3 py-1 rounded-full font-mono text-sm font-bold tracking-widest bg-brand-50 dark:bg-brand-500/15 text-brand-600 dark:text-brand-300">
              {badge}
            </span>
          </div>
        )}

        {urls.length > 1 && (
          <div className="mt-3 flex flex-wrap justify-center gap-1.5">
            {urls.map((u, idx) => (
              <button
                key={u}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono transition-colors ${
                  idx === selectedIdx
                    ? 'bg-brand-500 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {u.replace(/^https?:\/\//, '')}
              </button>
            ))}
          </div>
        )}

        <div className="mt-4 flex items-center gap-2 rounded-xl bg-slate-100/90 dark:bg-slate-800/80 px-3 py-2 text-left">
          <span className="flex-1 text-xs font-mono text-slate-700 dark:text-slate-200 truncate">
            {activeUrl}
          </span>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-brand-600"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            复制
          </button>
        </div>
      </div>
    </div>
  );
};

