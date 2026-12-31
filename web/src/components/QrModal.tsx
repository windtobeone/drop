import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy } from 'lucide-react';
import { copyTextSafe } from '../lib/clipboard';
import type { ToastVariant } from './ToastStack';
import { HigDialog } from './HigDialog';

interface QrModalProps {
  open: boolean;
  title: string;
  subtitle: string;
  urls: string[];
  badge?: string;
  dark: boolean;
  onClose: () => void;
  onNotify: (msg: string, variant?: ToastVariant) => void;
}

function readTokenColor(tokenName: string, fallbackVar: string): string {
  const styles = window.getComputedStyle(document.documentElement);
  const val = styles.getPropertyValue(tokenName).trim();
  return val || styles.getPropertyValue(fallbackVar).trim();
}

export const QrModal: React.FC<QrModalProps> = ({
  open,
  title,
  subtitle,
  urls,
  badge,
  dark,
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
    // Resolve QR dark/light colors dynamically from HIG semantic CSS variables (zero hardcoded hex)
    const darkColor = readTokenColor('--hig-text-primary', '--hig-tooltip-bg');
    const lightColor = readTokenColor('--hig-bg-surface', '--hig-bg-elevated');

    QRCode.toDataURL(activeUrl, {
      width: 240,
      margin: 2,
      color: { dark: darkColor, light: lightColor },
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
  }, [open, activeUrl, dark]);

  const handleCopy = async () => {
    if (!activeUrl) return;
    const ok = await copyTextSafe(activeUrl);
    if (ok) {
      setCopied(true);
      onNotify('已复制访问链接', 'success');
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      onNotify('无法写入剪贴板，请手动复制下方链接', 'destructive');
    }
  };

  return (
    <HigDialog
      open={open}
      title={title}
      subtitle={subtitle}
      size="sm"
      closeOnBackdrop={true}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="hig-btn"
            data-variant="primary"
            data-size="md"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            复制链接
          </button>
          <button
            type="button"
            onClick={onClose}
            className="hig-btn"
            data-variant="secondary"
            data-size="md"
          >
            关闭窗口
          </button>
        </>
      }
    >
      <div className="flex flex-col items-center text-center">
        <div className="inline-flex p-3 rounded-lg bg-bg-surface border border-border-subtle shadow-xs">
          {dataUrl ? (
            <img src={dataUrl} alt="二维码" className="w-52 h-52 rounded-sm" />
          ) : (
            <div className="w-52 h-52 flex items-center justify-center hig-caption">
              生成二维码中…
            </div>
          )}
        </div>

        {badge && (
          <div className="mt-3">
            <span className="hig-badge hig-mono" data-variant="accent">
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
                className="hig-btn hig-mono"
                data-variant={idx === selectedIdx ? 'primary' : 'secondary'}
                data-size="sm"
              >
                {u.replace(/^https?:\/\//, '')}
              </button>
            ))}
          </div>
        )}

        <div className="mt-4 w-full hig-card-subtle text-left">
          <div className="hig-caption mb-1">当前地址</div>
          <div className="hig-mono text-text-primary break-all">{activeUrl}</div>
        </div>
      </div>
    </HigDialog>
  );
};
