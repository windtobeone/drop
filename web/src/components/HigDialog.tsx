import React, { useEffect, useId, useRef, useState } from 'react';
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

// Module-level active dialog stack so stacked dialogs never collide on Esc/Tab/scroll locks.
const openDialogStack: string[] = [];

function isTopDialog(id: string): boolean {
  return openDialogStack.length > 0 && openDialogStack[openDialogStack.length - 1] === id;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null);
}

function findScrollableAncestor(target: HTMLElement | null, boundary: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = target;
  while (el && el !== boundary) {
    const style = window.getComputedStyle(el);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      el.scrollHeight > el.clientHeight + 1
    ) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

/**
 * Web Admin HIG compliant modal dialog:
 * - Event-based background scroll lock supporting nested scrollable lists/textareas
 * - Module-level dialog stack (only topmost dialog handles Esc, Tab trap, and scroll guard)
 * - Real Tab / Shift+Tab focus trap with recovery when focus falls outside dialog
 * - Initial focus runs strictly once on open transition (never steals focus on typing re-renders)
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
  const dialogId = useId();
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const lastActiveRef = useRef<HTMLElement | null>(null);
  const [stackDepth, setStackDepth] = useState(0);

  // Keep latest callbacks/props in refs so re-renders (e.g. typing in an input) never re-trigger initial focus.
  const onCloseRef = useRef(onClose);
  const closeOnEscRef = useRef(closeOnEsc);
  const initialFocusRefHolder = useRef(initialFocusRef);

  onCloseRef.current = onClose;
  closeOnEscRef.current = closeOnEsc;
  initialFocusRefHolder.current = initialFocusRef;

  // Effect 1: Register on stack + focus acquisition & restoration strictly bound to `open` transitions.
  useEffect(() => {
    if (!open) return;

    openDialogStack.push(dialogId);
    setStackDepth(openDialogStack.length - 1);
    lastActiveRef.current = document.activeElement as HTMLElement | null;

    const focusTimer = window.requestAnimationFrame(() => {
      if (!isTopDialog(dialogId)) return;
      const explicitTarget = initialFocusRefHolder.current?.current;
      if (explicitTarget) {
        explicitTarget.focus();
        return;
      }
      const container = backdropRef.current;
      if (!container) return;

      // Prefer first focusable control inside dialog body or footer rather than the top-right close icon.
      const bodyEl = container.querySelector<HTMLElement>('.hig-dialog-body');
      const bodyFocusables = bodyEl ? getFocusableElements(bodyEl) : [];
      if (bodyFocusables.length > 0) {
        bodyFocusables[0].focus();
        return;
      }
      const footerEl = container.querySelector<HTMLElement>('.hig-dialog-footer');
      const footerFocusables = footerEl ? getFocusableElements(footerEl) : [];
      if (footerFocusables.length > 0) {
        footerFocusables[0].focus();
        return;
      }
      const allFocusables = getFocusableElements(container);
      if (allFocusables.length > 0) {
        allFocusables[0].focus();
      }
    });

    return () => {
      window.cancelAnimationFrame(focusTimer);
      const idx = openDialogStack.lastIndexOf(dialogId);
      if (idx >= 0) {
        openDialogStack.splice(idx, 1);
      }
      if (
        lastActiveRef.current &&
        lastActiveRef.current.isConnected &&
        typeof lastActiveRef.current.focus === 'function'
      ) {
        lastActiveRef.current.focus();
      }
    };
  }, [open, dialogId]);

  // Effect 2: Keyboard trap (Esc / Tab) & event-based background scroll guard while open (topmost only).
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopDialog(dialogId)) return;
      const container = backdropRef.current;
      if (!container) return;

      if (e.key === 'Escape' && closeOnEscRef.current) {
        e.preventDefault();
        onCloseRef.current();
        return;
      }

      if (e.key === 'Tab') {
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (!active || !container.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
        return;
      }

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
      if (!isTopDialog(dialogId)) return;
      const container = backdropRef.current;
      if (!container) return;
      const target = e.target as HTMLElement | null;
      if (!target || !container.contains(target)) {
        e.preventDefault();
        return;
      }
      const scrollable = findScrollableAncestor(target, container);
      if (!scrollable) {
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
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', guardBackgroundScroll);
      window.removeEventListener('touchmove', guardBackgroundScroll);
    };
  }, [open, dialogId]);

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="hig-backdrop"
      data-state="open"
      role="presentation"
      style={{ zIndex: 50 + stackDepth * 2 }}
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget && isTopDialog(dialogId)) {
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
