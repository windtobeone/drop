import React, { useEffect, useRef } from 'react';

/**
 * Global viewport-pinned dark capsule Tooltip (150ms delay, never clipped by overflow containers).
 * Automatically attaches to any element with [data-tooltip].
 */
export const HigTooltip: React.FC = () => {
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let timer: number | null = null;
    let activeTarget: HTMLElement | null = null;

    const hide = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      activeTarget = null;
      const tip = tipRef.current;
      if (tip) {
        tip.removeAttribute('data-open');
        tip.setAttribute('aria-hidden', 'true');
      }
    };

    const showFor = (target: HTMLElement) => {
      const text = target.getAttribute('data-tooltip');
      const tip = tipRef.current;
      if (!text || !tip) return;

      activeTarget = target;
      tip.textContent = text;
      tip.setAttribute('data-open', 'true');
      tip.setAttribute('aria-hidden', 'false');

      const rect = target.getBoundingClientRect();
      const tipW = tip.offsetWidth || 80;
      const tipH = tip.offsetHeight || 26;

      let top = rect.top - tipH - 8;
      let left = rect.left + rect.width / 2 - tipW / 2;

      if (top < 8) {
        top = rect.bottom + 8;
      }
      if (left < 8) {
        left = 8;
      }
      if (left + tipW > window.innerWidth - 8) {
        left = window.innerWidth - tipW - 8;
      }

      tip.style.top = `${top}px`;
      tip.style.left = `${left}px`;
    };

    const onMouseOver = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tooltip]');
      if (!el) return;
      if (el === activeTarget) return;
      hide();
      timer = window.setTimeout(() => showFor(el), 150);
    };

    const onMouseOut = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tooltip]');
      if (!el) return;
      const rel = e.relatedTarget as Node | null;
      if (rel && el.contains(rel)) return;
      hide();
    };

    const onFocusIn = (e: FocusEvent) => {
      const el = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-tooltip]');
      if (el) showFor(el);
    };

    const onFocusOut = () => hide();

    document.addEventListener('mouseover', onMouseOver);
    document.addEventListener('mouseout', onMouseOut);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);

    return () => {
      hide();
      document.removeEventListener('mouseover', onMouseOver);
      document.removeEventListener('mouseout', onMouseOut);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, []);

  return <div ref={tipRef} className="hig-tooltip" role="tooltip" aria-hidden="true" />;
};

