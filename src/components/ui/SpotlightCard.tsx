import React from 'react';
import { useCursorSpotlight } from './hooks';

export interface SpotlightCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Disable the cursor tracking (e.g. for very large surfaces). */
  disabled?: boolean;
}

/**
 * Porcelain card with a cursor-tracking specular rim + sheen.
 * The pointer listeners live on this element only, and coordinates are
 * written through rAF into `--mx` / `--my`.
 *
 * The rim is a real child element (`.spot-rim`) so this card can be combined
 * with `.glass` — whose own `::before` is the dispersion rim — without the
 * two pseudo-elements fighting over the same slot.
 */
export const SpotlightCard = React.forwardRef<HTMLDivElement, SpotlightCardProps>(
  ({ className = '', disabled = false, children, ...rest }, ref) => {
    const { ref: spotRef, handlers } = useCursorSpotlight<HTMLDivElement>();

    const setRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        spotRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
      },
      [ref, spotRef]
    );

    return (
      <div
        ref={setRef}
        className={`card spot ${className}`}
        {...rest}
        {...(disabled ? {} : handlers)}
      >
        <i className="spot-rim" aria-hidden="true" />
        {children}
      </div>
    );
  }
);
SpotlightCard.displayName = 'SpotlightCard';
