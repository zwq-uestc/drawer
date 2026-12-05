import React from 'react';
import { useMagnetic } from './hooks';

export interface MagneticButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** How strongly the button follows the cursor (px per px). */
  strength?: number;
  /** Maximum pull in px (keep it at 2–4). */
  max?: number;
}

/**
 * Primary / secondary action with magnetic pull and a spring press.
 * The outer element only translates; the inner span owns the press scale,
 * so the two transforms never fight each other.
 */
export const MagneticButton = React.forwardRef<HTMLButtonElement, MagneticButtonProps>(
  ({ className = '', strength = 0.16, max = 4, children, ...rest }, ref) => {
    const { ref: magRef, handlers } = useMagnetic<HTMLButtonElement>(strength, max);

    const setRef = React.useCallback(
      (node: HTMLButtonElement | null) => {
        magRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) (ref as React.MutableRefObject<HTMLButtonElement | null>).current = node;
      },
      [magRef, ref]
    );

    return (
      <button ref={setRef} className={`magnet ${className}`} {...rest} {...handlers}>
        <span className="magnet-inner">{children}</span>
      </button>
    );
  }
);
MagneticButton.displayName = 'MagneticButton';
