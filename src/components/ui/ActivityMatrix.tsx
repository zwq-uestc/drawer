import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';

export interface MatrixRow {
  key: string;
  label: string;
  color: string;
  /** Activity count per column. */
  cells: number[];
  total: number;
}

export interface ActivityMatrixProps {
  rows: MatrixRow[];
  /** Label above each column (month, week…). */
  columns: string[];
  /** Tooltip detail per column (date range). */
  ranges: string[];
  onColumnCountChange: (count: number) => void;
  activeRowKey?: string | null;
  onSelectRow?: (key: string) => void;
  /** Currently filtered cell (row key + column index). */
  pickedCell?: { row: string; col: number } | null;
  /** Click a single cell to filter the drawers active in that period. */
  onSelectCell?: (rowKey: string, col: number) => void;
}

const LEVELS = [0.1, 0.28, 0.48, 0.72, 1];

interface Hover {
  row: number;
  col: number;
  x: number;
  y: number;
}

/**
 * Living dot matrix: soft rounded squares, one row per drawer category.
 * Hovering a dot lifts it, wakes its neighbours with a decaying ripple and
 * shows a thin liquid-glass tooltip; clicking a dot filters by that period.
 */
export const ActivityMatrix: React.FC<ActivityMatrixProps> = ({
  rows,
  columns,
  ranges,
  onColumnCountChange,
  activeRowKey,
  onSelectRow,
  pickedCell,
  onSelectCell,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const columnTrackRef = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);

  useLayoutEffect(() => {
    const track = columnTrackRef.current;
    if (!track) return;

    const fitColumns = () => {
      const trackWidth = track.getBoundingClientRect().width;
      const cellWidth = track.firstElementChild?.getBoundingClientRect().width ?? 0;
      if (trackWidth <= 0 || cellWidth <= 0) return;

      const gap = Number.parseFloat(getComputedStyle(track).columnGap);
      onColumnCountChange(Math.max(1, Math.floor((trackWidth + gap) / (cellWidth + gap))));
      setHover(null);
    };

    fitColumns();
    const observer = new ResizeObserver(fitColumns);
    observer.observe(track);
    return () => observer.disconnect();
  }, [onColumnCountChange]);

  const max = useMemo(() => {
    let m = 0;
    for (const r of rows) for (const c of r.cells) if (c > m) m = c;
    return m;
  }, [rows]);

  const levelOf = (value: number) => {
    if (value <= 0) return 0;
    if (max <= 1) return 4;
    return Math.min(4, 1 + Math.floor((value / max) * 3.999));
  };

  const showTip = (row: number, col: number, target: HTMLElement) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wr = wrap.getBoundingClientRect();
    const dr = target.getBoundingClientRect();
    setHover({
      row,
      col,
      x: dr.left - wr.left + dr.width / 2,
      y: dr.top - wr.top,
    });
  };

  return (
    <div ref={wrapRef} className="relative flex min-w-0 flex-1 select-none flex-col">
      <div className="flex flex-1 flex-col justify-between gap-1">
        {rows.map((row, ri) => {
          const isActive = activeRowKey === row.key;
          return (
            <div key={row.key} className="row flex items-center gap-3 rounded-lg py-0.5">
              <button
                type="button"
                onClick={() => onSelectRow?.(row.key)}
                className="group flex w-[132px] flex-none items-center gap-2 text-left"
                title={`只看「${row.label}」`}
              >
                <span
                  className="row-dot h-2 w-2 flex-none rounded-full"
                  style={{ background: row.color }}
                />
                <span
                  className={`row-title truncate text-[12.5px] ${
                    isActive ? 'font-semibold text-ink-1' : 'text-ink-2'
                  }`}
                >
                  {row.label}
                </span>
              </button>

              <div className="flex min-w-0 flex-1 items-center gap-[5px]">
                {row.cells.map((value, ci) => {
                  const level = levelOf(value);
                  const dist = hover && hover.row === ri ? Math.abs(hover.col - ci) : 99;
                  const isSelf = dist === 0;
                  const picked = pickedCell?.row === row.key && pickedCell.col === ci;
                  const scale = isSelf ? 1.5 : dist === 1 ? 1.16 : dist === 2 ? 1.07 : undefined;
                  return (
                    <span
                      key={ci}
                      onPointerEnter={(e) => showTip(ri, ci, e.currentTarget)}
                      onPointerLeave={() => setHover(null)}
                      onClick={() => onSelectCell?.(row.key, ci)}
                      className={`mx-dot flex-none ${picked ? 'is-picked' : ''}`}
                      style={{
                        background: row.color,
                        opacity: value <= 0 ? 0.1 : LEVELS[level],
                        transform: scale ? `scale(${scale})` : undefined,
                        boxShadow: isSelf ? `0 0 0 3px ${row.color}26` : undefined,
                      }}
                    />
                  );
                })}
              </div>

              <span className="num w-9 flex-none text-right text-[11.5px] text-ink-4">
                {row.total}
              </span>
            </div>
          );
        })}
      </div>

      {/* column labels — nowrap so "11月" never stacks */}
      <div className="mt-2 flex items-center gap-3">
        <span className="w-[132px] flex-none" />
        <div ref={columnTrackRef} className="flex min-w-0 flex-1 items-center gap-[5px]">
          {columns.map((label, i) => (
            <span
              key={i}
              className="flex-none overflow-visible whitespace-nowrap text-[10px] text-ink-4"
              style={{ width: 10 }}
            >
              {label}
            </span>
          ))}
        </div>
        <span className="w-9 flex-none" />
      </div>

      {hover && rows[hover.row] && (
        /* outer element owns the position, inner element owns the animation —
           otherwise `pop-in` would overwrite the centring transform. */
        <div
          className="pointer-events-none absolute z-30"
          style={{
            left: hover.x,
            top: hover.y - 10,
            transform: 'translate3d(-50%, -100%, 0)',
          }}
        >
          <div className="pop-glass glass px-2.5 py-1.5">
            <div className="whitespace-nowrap text-[11.5px] font-semibold text-ink-1">
              {rows[hover.row].label}
            </div>
            <div className="whitespace-nowrap text-[11px] text-ink-3">
              {ranges[hover.col] ?? columns[hover.col]}
            </div>
            <div className="num mt-0.5 whitespace-nowrap text-[11px] text-ink-2">
              {rows[hover.row].cells[hover.col]} 次活跃
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
