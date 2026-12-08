import React, { useEffect, useRef, useState } from 'react';
import { LampDesk } from 'lucide-react';
import { subscribeLamp } from './lampStore';

/**
 * The cursor is a desk lamp.
 *
 * A single composited light pool follows the pointer (transform only — no
 * style recalculation, no repaint), so every surface under the cursor is
 * warmed up and everything else falls gently into shade.
 */
export const LampLight: React.FC = () => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return subscribeLamp((x, y) => {
      const el = ref.current;
      if (el) el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    });
  }, []);

  return <div ref={ref} className="lamp-light" aria-hidden="true" />;
};

export interface LampToggleProps {
  dark: boolean;
  onToggle: () => void;
}

/**
 * The theme switch is the lamp's own switch: clicking it spills a warm flash
 * of light from the button across the whole desk while the room dims.
 */
export const LampToggle: React.FC<LampToggleProps> = ({ dark, onToggle }) => {
  const ref = useRef<HTMLButtonElement | null>(null);
  const [flash, setFlash] = useState<{ x: number; y: number; id: number } | null>(null);

  const handle = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setFlash({ x: r.left + r.width / 2, y: r.top + r.height / 2, id: Date.now() });
    onToggle();
  };

  return (
    <>
      <button
        ref={ref}
        type="button"
        onClick={handle}
        className={`lamp-switch ${dark ? 'is-off' : 'is-on'}`}
        title={dark ? '开灯（切换到浅色）' : '关灯（切换到深色）'}
        aria-label="切换浅色或深色主题"
      >
        <LampDesk />
        <span className="lamp-switch-glow" aria-hidden="true" />
      </button>
      {flash && (
        <span
          key={flash.id}
          className="lamp-flash"
          style={{ left: flash.x, top: flash.y }}
          onAnimationEnd={() => setFlash(null)}
          aria-hidden="true"
        />
      )}
    </>
  );
};
