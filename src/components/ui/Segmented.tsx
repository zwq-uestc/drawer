import React, { useLayoutEffect, useRef, useState } from 'react';

export interface SegOption<T extends string = string> {
  id: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
}

export interface SegmentedProps<T extends string = string> {
  options: SegOption<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Segmented control with a real sliding thumb.
 * The thumb is measured from the active item and moved with `transform` only,
 * so switching is a single composited animation (spring overshoot).
 */
export function Segmented<T extends string = string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
}: SegmentedProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      const el = itemRefs.current[value];
      if (el) setThumb({ x: el.offsetLeft, w: el.offsetWidth });
    };
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    return () => ro.disconnect();
    // `options.length` instead of the array identity: inline option arrays
    // must not tear down the observer on every parent render.
  }, [value, options.length]);

  return (
    <div ref={trackRef} className={`seg ${className}`} role="group" aria-label={ariaLabel}>
      <span
        aria-hidden="true"
        className="seg-thumb"
        style={{
          width: thumb ? thumb.w : 0,
          transform: thumb ? `translate3d(${thumb.x}px, 0, 0)` : 'translate3d(-999px, 0, 0)',
          opacity: thumb ? 1 : 0,
        }}
      />
      {options.map((opt) => (
        <button
          key={opt.id}
          type="button"
          ref={(node) => {
            itemRefs.current[opt.id] = node;
          }}
          onClick={() => onChange(opt.id)}
          aria-pressed={opt.id === value}
          className={`seg-item ${opt.id === value ? 'is-active' : ''}`}
        >
          {opt.icon}
          {opt.label}
        </button>
      ))}
    </div>
  );
}
