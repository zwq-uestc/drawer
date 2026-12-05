import React from 'react';

interface Props {
  color?: string;
  className?: string;
}

function shade(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.min(255, Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function tint(hex: string, amount: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#F8EBD8';
  const r = Math.round(parseInt(clean.slice(0, 2), 16) + (255 - parseInt(clean.slice(0, 2), 16)) * amount);
  const g = Math.round(parseInt(clean.slice(2, 4), 16) + (255 - parseInt(clean.slice(2, 4), 16)) * amount);
  const b = Math.round(parseInt(clean.slice(4, 6), 16) + (255 - parseInt(clean.slice(4, 6), 16)) * amount);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export const DrawerFolderIllustration: React.FC<Props> = ({ color = '#D69A43', className = 'h-14 w-auto' }) => {
  const backFill = shade(color, 0.88);
  const frontFill = tint(color, 0.16);
  const paperFill = tint(color, 0.78);
  const labelFill = tint(color, 0.68);
  const strokeColor = shade(color, 0.78);

  return (
    <svg viewBox="0 0 140 66" className={className} aria-hidden="true">
      <path
        d="M24 8 H62 L72 18 H116 Q122 18 122 24 V55 Q122 60 116 60 H24 Q18 60 18 54 V14 Q18 8 24 8"
        fill={backFill}
      />
      <rect
        x="34"
        y="15"
        width="71"
        height="39"
        rx="3"
        fill={paperFill}
        transform="rotate(-4 69 34)"
      />
      <path
        d="M18 29 Q18 24 24 24 H118 Q124 24 124 30 L118 55 Q117 60 111 60 H25 Q19 60 18 54 Z"
        fill={frontFill}
      />
      <rect x="52" y="37" width="36" height="12" rx="2.5" fill={labelFill} />
      <path d="M59 43 H81" stroke={strokeColor} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
};
