import React from 'react';
import { useTilt3D } from './hooks';

export interface TiltCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Maximum rotation in degrees (default 3.5). */
  max?: number;
}

/**
 * A porcelain tile that behaves like a slab of optical glass held in the hand:
 * ±max° tilt following the cursor, plus `--px` / `--py` for inner parallax.
 */
export const TiltCard = React.forwardRef<HTMLDivElement, TiltCardProps>(
  ({ className = '', max = 3.5, children, ...rest }, ref) => {
    const { ref: tiltRef, handlers } = useTilt3D<HTMLDivElement>(max);

    const setRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        tiltRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
      },
      [ref, tiltRef]
    );

    return (
      <div ref={setRef} className={`card tilt ${className}`} {...rest} {...handlers}>
        {children}
      </div>
    );
  }
);
TiltCard.displayName = 'TiltCard';

/** Inner layer that drifts against the tilt for a parallax depth cue. */
export const TiltLayer: React.FC<{
  depth?: number;
  className?: string;
  children?: React.ReactNode;
}> = ({ depth = 8, className = '', children }) => (
  <div
    className={className}
    style={{
      transform: `translate3d(calc(var(--px, 0) * ${-depth}px), calc(var(--py, 0) * ${-depth}px), 0)`,
      transition: 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1)',
      willChange: 'transform',
    }}
  >
    {children}
  </div>
);
