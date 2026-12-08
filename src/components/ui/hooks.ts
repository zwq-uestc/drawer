import { useCallback, useEffect, useRef } from 'react';

/**
 * Micro-interaction hooks.
 *
 * All three hooks attach their pointer listeners only to the single element
 * they are bound to (no document/global listeners) and write to the element
 * through `requestAnimationFrame`, so a screen full of cards costs nothing
 * until the cursor actually enters one of them.
 */

function clamp(v: number, min: number, max: number) {
  return v < min ? min : v > max ? max : v;
}

/* -------------------------------------------------------------------------- */
/* Cursor-tracking specular rim & sheen                                        */
/* -------------------------------------------------------------------------- */

export interface SpotlightHandlers<T extends HTMLElement> {
  onPointerEnter: (e: React.PointerEvent<T>) => void;
  onPointerMove: (e: React.PointerEvent<T>) => void;
  onPointerLeave: () => void;
}

export function useCursorSpotlight<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const frame = useRef(0);
  const point = useRef({ x: 0, y: 0 });

  const paint = useCallback(() => {
    frame.current = 0;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${point.current.x - rect.left}px`);
    el.style.setProperty('--my', `${point.current.y - rect.top}px`);
    // Shadow falls away from the lamp (the cursor), like a real object on a desk.
    const dx = point.current.x - (rect.left + rect.width / 2);
    const dy = point.current.y - (rect.top + rect.height / 2);
    const dist = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, dist / 280) * 16;
    el.style.setProperty('--sx', `${((-dx / dist) * reach).toFixed(1)}px`);
    el.style.setProperty('--sy', `${((-dy / dist) * reach).toFixed(1)}px`);
  }, []);

  const onPointerEnter = useCallback(
    (e: React.PointerEvent<T>) => {
      point.current.x = e.clientX;
      point.current.y = e.clientY;
      const el = ref.current;
      if (el) el.style.setProperty('--spot-o', '1');
      paint();
    },
    [paint]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<T>) => {
      point.current.x = e.clientX;
      point.current.y = e.clientY;
      if (!frame.current) frame.current = requestAnimationFrame(paint);
    },
    [paint]
  );

  const onPointerLeave = useCallback(() => {
    const el = ref.current;
    if (el) el.style.setProperty('--spot-o', '0');
  }, []);

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    []
  );

  const handlers: SpotlightHandlers<T> = { onPointerEnter, onPointerMove, onPointerLeave };
  return { ref, handlers };
}

/* -------------------------------------------------------------------------- */
/* Magnetic pull (2–4px follow, spring back on release)                        */
/* -------------------------------------------------------------------------- */

export function useMagnetic<T extends HTMLElement>(strength = 0.16, max = 4) {
  const ref = useRef<T | null>(null);
  const frame = useRef(0);
  const point = useRef({ x: 0, y: 0 });

  const paint = useCallback(() => {
    frame.current = 0;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dx = point.current.x - (rect.left + rect.width / 2);
    const dy = point.current.y - (rect.top + rect.height / 2);
    const tx = clamp(dx * strength, -max, max);
    const ty = clamp(dy * strength, -max, max);
    el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
  }, [max, strength]);

  const onPointerEnter = useCallback((e: React.PointerEvent<T>) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = 'transform 90ms linear';
    point.current.x = e.clientX;
    point.current.y = e.clientY;
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<T>) => {
      point.current.x = e.clientX;
      point.current.y = e.clientY;
      if (!frame.current) frame.current = requestAnimationFrame(paint);
    },
    [paint]
  );

  const onPointerLeave = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    el.style.transition = '';
    el.style.transform = '';
  }, []);

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    []
  );

  return {
    ref,
    handlers: { onPointerEnter, onPointerMove, onPointerLeave },
  };
}

/* -------------------------------------------------------------------------- */
/* Spatial micro-tilt (±3.5° max) with inner parallax variables                */
/* -------------------------------------------------------------------------- */

export function useTilt3D<T extends HTMLElement>(max = 3.5) {
  const ref = useRef<T | null>(null);
  const frame = useRef(0);
  const point = useRef({ x: 0, y: 0 });

  const paint = useCallback(() => {
    frame.current = 0;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = clamp(((point.current.x - rect.left) / rect.width) * 2 - 1, -1, 1);
    const ny = clamp(((point.current.y - rect.top) / rect.height) * 2 - 1, -1, 1);
    el.style.transform = `perspective(1100px) rotateX(${(-ny * max).toFixed(2)}deg) rotateY(${(
      nx * max
    ).toFixed(2)}deg) translate3d(0,0,0)`;
    el.style.setProperty('--px', nx.toFixed(3));
    el.style.setProperty('--py', ny.toFixed(3));
  }, [max]);

  const onPointerEnter = useCallback((e: React.PointerEvent<T>) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = 'transform 80ms linear';
    point.current.x = e.clientX;
    point.current.y = e.clientY;
  }, []);

  const onPointerMove = useCallback(
    (e: React.PointerEvent<T>) => {
      point.current.x = e.clientX;
      point.current.y = e.clientY;
      if (!frame.current) frame.current = requestAnimationFrame(paint);
    },
    [paint]
  );

  const onPointerLeave = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    el.style.transition = '';
    el.style.transform = '';
    el.style.setProperty('--px', '0');
    el.style.setProperty('--py', '0');
  }, []);

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    []
  );

  return {
    ref,
    handlers: { onPointerEnter, onPointerMove, onPointerLeave },
  };
}
