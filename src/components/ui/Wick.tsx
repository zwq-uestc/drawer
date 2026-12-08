import React, { useEffect, useRef } from 'react';
import { subscribeLamp } from './lampStore';

export interface WickProps {
  size?: number;
  /** Thinking / running: the wick glows, breathes and spins a spark. */
  active?: boolean;
  /** The user is typing: the wick squashes like a soft droplet. */
  typing?: boolean;
  className?: string;
}

/**
 * 「灯芯」— the living presence of the AI.
 *
 * A small flame-shaped sprite whose eyes follow the lamp (your cursor),
 * blinks now and then, breathes while it thinks and squashes when you type.
 * Only `transform` and `opacity` animate; the pupils are moved through the
 * shared lamp store, so the whole sprite costs two tiny composited layers.
 */
export const Wick: React.FC<WickProps> = ({ size = 26, active = false, typing = false, className = '' }) => {
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const pupilRefs = useRef<Array<HTMLSpanElement | null>>([]);

  useEffect(() => {
    return subscribeLamp((x, y) => {
      const root = rootRef.current;
      if (!root) return;
      const r = root.getBoundingClientRect();
      const dx = x - (r.left + r.width / 2);
      const dy = y - (r.top + r.height / 2);
      const dist = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, dist / 160) * (size * 0.085);
      const tx = (dx / dist) * reach;
      const ty = (dy / dist) * reach;
      for (const p of pupilRefs.current) {
        if (p) p.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
      }
    });
  }, [size]);

  return (
    <span
      ref={rootRef}
      className={`wick ${active ? 'is-active' : ''} ${typing ? 'is-typing' : ''} ${className}`}
      style={{ height: size, width: size }}
      aria-hidden="true"
    >
      <span className="wick-body" />
      <span className="wick-eye" style={{ left: '27%' }}>
        <span
          className="wick-pupil"
          ref={(n) => {
            pupilRefs.current[0] = n;
          }}
        />
      </span>
      <span className="wick-eye" style={{ left: '57%' }}>
        <span
          className="wick-pupil"
          ref={(n) => {
            pupilRefs.current[1] = n;
          }}
        />
      </span>
      {active && (
        <span className="wick-orbit">
          <i />
        </span>
      )}
    </span>
  );
};
