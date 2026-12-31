import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export interface HigDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  size?: 'alert' | 'sm' | 'md' | 'lg';
  variant?: 'default' | 'alert-destructive';
  closeOnBackdrop?: boolean;
  closeOnEsc?: boolean;
  showCloseButton?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null);
}

/**
 * Web Admin HIG compliant modal dialog:
 * - Event-based background scroll lock (NEVER toggles overflow: hidden on html/body)
 * - Real Tab / Shift+Tab focus trap + focus return on close
 * - Left-aligned footer; supports Plan B alert-destructive initial focus on Cancel
 */
export const HigDialog: React.FC<HigDialogProps> = ({
  open,
  title,
  subtitle,
  size = 'sm',
  variant = 'default',
  closeOnBackdrop = false,
  closeOnEsc = true,
  showCloseButton = true,
  initialFocusRef,
  onClose,
  footer,
  children,
}) => {
  const titleId = useId();
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const lastActiveRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    lastActiveRef.current = document.activeElement as HTMLElement | null;

    const focusTimer = window.requestAnimationFrame(() => {
      if (initialFocusRef?.current) {
        initialFocusRef.current.focus();
        return;
      }
      const container = backdropRef.current;
      if (!container) return;
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      const container = backdropRef.current;
      if (!container) return;

      if (e.key === 'Escape' && closeOnEsc) {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === 'Tab') {
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

      // Block background scroll keys without mutating html/body overflow
      if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key)) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName || '';
        const inEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
        if (!inEditable && !(e.key === ' ' && tag === 'BUTTON')) {
          e.preventDefault();
        }
      }
    };

    const guardBackgroundScroll = (e: Event) => {
      const container = backdropRef.current;
      if (!container) return;
      const target = e.target as HTMLElement | null;
      const scrollable = target?.closest('.hig-dialog-body, textarea') as HTMLElement | null;
      if (!scrollable || !container.contains(scrollable)) {
        e.preventDefault();
        return;
      }
      if (scrollable.scrollHeight <= scrollable.clientHeight) {
        e.preventDefault();
        return;
      }
      if (e.type === 'wheel') {
        const we = e as WheelEvent;
        const atTop = scrollable.scrollTop <= 0 && we.deltaY < 0;
        const atBottom =
          scrollable.scrollTop + scrollable.clientHeight >= scrollable.scrollHeight - 1 &&
          we.deltaY > 0;
        if (atTop || atBottom) {
          e.preventDefault();
        }
      }
    };

    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', guardBackgroundScroll, { passive: false });
    window.addEventListener('touchmove', guardBackgroundScroll, { passive: false });

    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', guardBackgroundScroll);
      window.removeEventListener('touchmove', guardBackgroundScroll);
      if (lastActiveRef.current && typeof lastActiveRef.current.focus === 'function') {
        lastActiveRef.current.focus();
      }
    };
  }, [open, closeOnEsc, onClose, initialFocusRef]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="hig-backdrop"
      data-state="open"
      role="presentation"
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="hig-modal"
        role={variant === 'alert-destructive' ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        data-size={size}
        data-variant={variant === 'alert-destructive' ? 'alert-destructive' : undefined}
      >
        <div className="hig-dialog-header">
          <div className="min-w-0 pr-3">
            <h3 id={titleId} className="hig-section-title truncate">
              {title}
            </h3>
            {subtitle && <p className="hig-caption mt-1 truncate">{subtitle}</p>}
          </div>
          {showCloseButton && (
            <button
              type="button"
              onClick={onClose}
              className="hig-btn hig-btn-icon shrink-0"
              data-variant="ghost"
              data-size="sm"
              aria-label="关闭窗口"
              data-tooltip="关闭窗口"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="hig-dialog-body">{children}</div>

        {footer && <div className="hig-dialog-footer">{footer}</div>}
      </div>
    </div>
  );
};

