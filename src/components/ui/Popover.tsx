import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface PopoverProps {
  open: boolean;
  /** Element the popover is anchored to. */
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right';
  width?: number;
  className?: string;
  children: React.ReactNode;
}

/**
 * Popover rendered into `document.body`.
 *
 * Chromium disables a descendant's `backdrop-filter` when an ancestor already
 * has one, so menus that live inside the glass composer would degrade to a flat
 * translucent box. Portalling to the top layer restores real liquid glass.
 */
export const Popover: React.FC<PopoverProps> = ({
  open,
  anchorRef,
  onClose,
  placement = 'top',
  align = 'left',
  width = 288,
  className = '',
  children,
}) => {
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const margin = 8;
      let left = align === 'left' ? r.left : r.right - width;
      left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
      if (placement === 'top') {
        setPos({ left, bottom: window.innerHeight - r.top + margin });
      } else {
        setPos({ left, top: r.bottom + margin });
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchorRef, align, placement, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose, anchorRef]);

  if (!open || !pos) return null;

  return createPortal(
    <div
      ref={popRef}
      className={`pop-portal glass ${className}`}
      style={{
        left: pos.left,
        top: pos.top,
        bottom: pos.bottom,
        width,
        ['--pop-origin' as string]: placement === 'top' ? '50% 100%' : '50% 0%',
      }}
    >
      {children}
    </div>,
    document.body
  );
};
