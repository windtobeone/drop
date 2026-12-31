import React, { useEffect, useRef } from 'react';

export type ToastVariant = 'success' | 'info' | 'destructive';

export interface ActiveToast {
  seq: number;
  message: string;
  variant: ToastVariant;
}

/**
 * Web Admin HIG Single-Slot In-Place Toast:
 * - Strictly maximum 1 Toast visible at a time (zero vertical stacking)
 * - Consecutive notifications update in place with subtle pulse animation (no re-drop jitter)
 */
export const ToastStack: React.FC<{ toast: ActiveToast | null }> = ({ toast }) => {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const prevSeqRef = useRef<number>(0);

  useEffect(() => {
    const el = boxRef.current;
    if (!toast || !el) {
      prevSeqRef.current = 0;
      return;
    }
    if (prevSeqRef.current !== 0 && prevSeqRef.current !== toast.seq) {
      el.removeAttribute('data-updating');
      void el.offsetWidth;
      el.setAttribute('data-updating', 'true');
    }
    prevSeqRef.current = toast.seq;
  }, [toast]);

  if (!toast) return null;

  const badgeVariant = toast.variant === 'info' ? 'accent' : toast.variant;
  const badgeLabel =
    toast.variant === 'destructive' ? '警告' : toast.variant === 'info' ? '提示' : '成功';

  return (
    <div className="hig-toast-region" role="status" aria-live="polite">
      <div ref={boxRef} className="hig-toast hig-glass" data-variant={toast.variant}>
        <span className="hig-badge shrink-0" data-variant={badgeVariant}>
          {badgeLabel}
        </span>
        <span className="hig-toast-text flex-1 text-text-primary">{toast.message}</span>
      </div>
    </div>
  );
};
