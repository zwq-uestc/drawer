import React from 'react';
import { useCursorSpotlight } from './hooks';

type Radius = 'card' | 'panel' | 'island' | 'pill' | 'ctl';

const RADIUS: Record<Radius, string> = {
  card: 'rounded-card',
  panel: 'rounded-panel',
  island: 'rounded-island',
  pill: 'rounded-full',
  ctl: 'rounded-ctl',
};

export interface LiquidSurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
  /**
   * `true` → real optical glass (backdrop-filter). Only use on small floating
   * layers: island, command bar, popovers, tooltips, floating composer, toast.
   * `false` (default) → porcelain card: no backdrop-filter, 60fps safe.
   */
  glass?: boolean;
  /** Cursor-tracking specular rim + sheen. */
  spot?: boolean;
  /** Hover lift with spring settle. */
  lift?: boolean;
  /** Quieter surface: no shadow, tinted fill. */
  quiet?: boolean;
  radius?: Radius;
}

/**
 * The single surface primitive of the design system.
 * Every panel in the app is either porcelain (default) or liquid glass.
 * With `glass` + `spot` the three optical layers stack: dispersion rim
 * (`::before`), cursor sheen (`::after`) and the refracting rim child.
 */
export const LiquidSurface = React.forwardRef<HTMLDivElement, LiquidSurfaceProps>(
  (
    {
      glass = false,
      spot = false,
      lift = false,
      quiet = false,
      radius = 'card',
      className = '',
      children,
      ...rest
    },
    ref
  ) => {
    const { ref: spotRef, handlers } = useCursorSpotlight<HTMLDivElement>();
    const setRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        spotRef.current = node;
        if (typeof ref === 'function') ref(node);
        else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
      },
      [ref, spotRef]
    );

    const cls = [
      glass ? 'glass' : quiet ? 'card-quiet' : 'card',
      RADIUS[radius],
      spot ? 'spot' : '',
      lift ? 'card-lift' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div ref={setRef} className={cls} {...rest} {...(spot ? handlers : {})}>
        {spot && <i className="spot-rim" aria-hidden="true" />}
        {children}
      </div>
    );
  }
);
LiquidSurface.displayName = 'LiquidSurface';

/** Small floating glass capsule — engine status, tooltips, floating chips. */
export const GlassPill = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & { radius?: Radius }
>(({ className = '', radius = 'pill', children, ...rest }, ref) => (
  <div ref={ref} className={`glass ${RADIUS[radius]} ${className}`} {...rest}>
    {children}
  </div>
));
GlassPill.displayName = 'GlassPill';
