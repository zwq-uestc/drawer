import React, { useLayoutEffect, useRef, useState } from 'react';
import { useMagnetic } from './hooks';

export interface IslandItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  badge?: number;
  /** Breathing liquid halo (AI running). */
  live?: boolean;
}

export interface GlassIslandProps {
  items: IslandItem[];
  activeKey: string;
  onSelect: (key: string) => void;
  brand?: React.ReactNode;
  side?: React.ReactNode;
}

const IslandButton: React.FC<{
  item: IslandItem;
  active: boolean;
  onSelect: (key: string) => void;
  register: (key: string, node: HTMLButtonElement | null) => void;
}> = ({ item, active, onSelect, register }) => {
  // Magnetism lives on the whole row, not only the 15px icon.
  const { ref, handlers } = useMagnetic<HTMLButtonElement>(0.1, 3);
  const setRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      ref.current = node;
      register(item.key, node);
    },
    [ref, register, item.key]
  );

  return (
    <button
      type="button"
      ref={setRef}
      {...handlers}
      onClick={() => onSelect(item.key)}
      aria-current={active ? 'page' : undefined}
      className={`island-item ${active ? 'is-active' : ''}`}
    >
      {item.icon}
      <span>{item.label}</span>
      {item.live && (
        <span className="island-live" aria-label="运行中">
          <i />
        </span>
      )}
      {item.badge != null && item.badge > 0 && (
        <span className="island-badge num">{item.badge > 999 ? '999+' : item.badge}</span>
      )}
    </button>
  );
};

/**
 * Top-centred floating liquid-glass island.
 * The active indicator is a shared-element pill that slides with a spring
 * overshoot and briefly stretches along its travel axis (droplet settle).
 * Only `transform` / `opacity` animate.
 */
export const GlassIsland: React.FC<GlassIslandProps> = ({
  items,
  activeKey,
  onSelect,
  brand,
  side,
}) => {
  const navRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const prevX = useRef(0);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const [stretch, setStretch] = useState(0);

  const register = React.useCallback((key: string, node: HTMLButtonElement | null) => {
    itemRefs.current[key] = node;
  }, []);

  useLayoutEffect(() => {
    const el = itemRefs.current[activeKey];
    if (!el) return;
    const x = el.offsetLeft;
    const w = el.offsetWidth;
    setPill({ x, w });
    const dir = x > prevX.current ? 1 : x < prevX.current ? -1 : 0;
    prevX.current = x;
    if (dir === 0) return;
    setStretch(dir);
    const t = setTimeout(() => setStretch(0), 230);
    return () => clearTimeout(t);
  }, [activeKey, items.length]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const el = itemRefs.current[activeKey];
      if (el) setPill({ x: el.offsetLeft, w: el.offsetWidth });
    });
    ro.observe(nav);
    return () => ro.disconnect();
  }, [activeKey]);

  return (
    <nav className="island glass" aria-label="主导航">
      {brand}

      <div ref={navRef} className="island-nav">
        <span
          aria-hidden="true"
          className="island-pill"
          style={{
            width: pill ? pill.w : 0,
            transform: pill
              ? `translate3d(${pill.x}px, 0, 0) scaleX(${stretch ? 1.12 : 1})`
              : 'translate3d(-999px, 0, 0)',
            opacity: pill ? 1 : 0,
            ['--pill-origin' as string]: stretch >= 0 ? 'left center' : 'right center',
          }}
        />
        {items.map((item) => (
          <IslandButton
            key={item.key}
            item={item}
            active={item.key === activeKey}
            onSelect={onSelect}
            register={register}
          />
        ))}
      </div>

      {side}
    </nav>
  );
};
