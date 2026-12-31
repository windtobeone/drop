import React from 'react';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

export interface ToastItem {
  id: number;
  message: string;
  tone: 'info' | 'success' | 'error';
}

export const ToastStack: React.FC<{ toasts: ToastItem[] }> = ({ toasts }) => {
  if (toasts.length === 0) return null;

  return (
    <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 flex flex-col items-center gap-2 pointer-events-none px-4 w-full max-w-md">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-medium shadow-lg backdrop-blur-xl border animate-float-in ${
            t.tone === 'success'
              ? 'bg-emerald-50/95 dark:bg-emerald-950/90 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
              : t.tone === 'error'
                ? 'bg-rose-50/95 dark:bg-rose-950/90 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
                : 'bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border-slate-200 dark:border-slate-700'
          }`}
        >
          {t.tone === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />}
          {t.tone === 'error' && <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />}
          {t.tone === 'info' && <Info className="w-4 h-4 text-brand-500 shrink-0" />}
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
};

