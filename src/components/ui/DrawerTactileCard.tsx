import React, { useMemo } from 'react';
import {
  ArrowUpRight,
  Calendar,
  FileText,
  Folder,
  FolderSearch,
  HardDrive,
  Sparkles,
} from 'lucide-react';
import type { WorkDrawer } from '@shared/types';
import { useCursorSpotlight } from './hooks';

const FALLBACK = '#6056DB';

/**
 * Paper tone for the peeking sheets.
 * Mixed against the theme surface instead of pure white, so the sheets stay
 * tinted porcelain in light mode and smoked glass in dark mode.
 */
function sheetTone(color: string, weight: number): string {
  const safe = /^#[0-9a-f]{6}$/i.test(color || '') ? color : FALLBACK;
  return `color-mix(in srgb, ${safe} ${weight}%, rgb(var(--c-surface-2)))`;
}

export interface DrawerTactileCardProps {
  drawer: WorkDrawer;
  selected?: boolean;
  /** Stagger index for the entrance animation. */
  index?: number;
  onOpen: () => void;
  /** Reveal the first associated path in Explorer. */
  onReveal?: () => void;
  /** Ask the AI assistant about this drawer. */
  onAskAi?: () => void;
}

/**
 * A work drawer rendered as a physical drawer: on hover the card floats, the
 * paper sheets inside slide out a little (staggered spring) with the real
 * names of the most recent files printed on them, and the quick actions glide
 * in from the right. Nothing in the layout moves — only transforms/opacities.
 */
export const DrawerTactileCard: React.FC<DrawerTactileCardProps> = React.memo(
  ({ drawer, selected = false, index = 0, onOpen, onReveal, onAskAi }) => {
    const color = /^#[0-9a-f]{6}$/i.test(drawer.color || '') ? drawer.color : FALLBACK;
    const sheets = [sheetTone(color, 14), sheetTone(color, 24), sheetTone(color, 36)];
    const hasPath = (drawer.items?.length ?? 0) > 0;
    const { ref, handlers } = useCursorSpotlight<HTMLDivElement>();

    const recent = useMemo(() => {
      const items = drawer.items ?? [];
      return [...items].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, 2);
    }, [drawer.items]);

    const handleKey = (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onOpen();
      }
    };

    return (
      <div
        ref={ref}
        {...handlers}
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={handleKey}
        aria-pressed={selected}
        className={`dt-card spot rise flex flex-col p-4 ${selected ? 'is-selected' : ''}`}
        style={{ ['--i' as string]: index }}
      >
        <i className="spot-rim" aria-hidden="true" />

        {/* quick actions — glide in from the right on hover */}
        <div className="dt-actions absolute right-3 top-3 z-20 flex items-center gap-1">
          {onReveal && (
            <button
              type="button"
              title={hasPath ? '在资源管理器中定位' : '该抽屉暂无关联路径'}
              aria-label="定位目录"
              disabled={!hasPath}
              onClick={(e) => {
                e.stopPropagation();
                if (hasPath) onReveal();
              }}
              className="btn btn-icon btn-xs btn-secondary"
            >
              <FolderSearch />
            </button>
          )}
          {onAskAi && (
            <button
              type="button"
              title="就这个抽屉询问 AI"
              aria-label="询问 AI"
              onClick={(e) => {
                e.stopPropagation();
                onAskAi();
              }}
              className="btn btn-icon btn-xs btn-secondary"
            >
              <Sparkles />
            </button>
          )}
          <button
            type="button"
            title="打开详情"
            aria-label="打开详情"
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
            className="btn btn-icon btn-xs btn-secondary"
          >
            <ArrowUpRight />
          </button>
        </div>

        {/* the drawer well: stacked sheets that peek out on hover */}
        <div className="relative h-[84px] w-full">
          <div
            aria-hidden="true"
            className="dt-sheet dt-sheet-3 absolute inset-x-4 bottom-[26px] h-[44px] overflow-hidden rounded-[10px] border border-line-soft"
            style={{ background: sheets[0] }}
          />
          <div
            aria-hidden="true"
            className="dt-sheet dt-sheet-2 absolute inset-x-2 bottom-[18px] h-[48px] overflow-hidden rounded-[11px] border border-line-soft"
            style={{ background: sheets[1] }}
          >
            {recent[1] && <span className="dt-sheet-label">{recent[1].displayName}</span>}
          </div>
          <div
            aria-hidden="true"
            className="dt-sheet dt-sheet-1 absolute inset-x-1 bottom-[10px] h-[52px] overflow-hidden rounded-[12px] border border-line-soft"
            style={{ background: sheets[2] }}
          >
            {recent[0] && <span className="dt-sheet-label">{recent[0].displayName}</span>}
          </div>
          <div className="absolute inset-x-0 bottom-0 z-10 flex h-[56px] items-center gap-2.5 rounded-[13px] border border-line bg-surface px-3 shadow-e1">
            <span
              className="flex h-8 w-8 flex-none items-center justify-center rounded-[10px]"
              style={{ background: sheetTone(color, 20), color }}
            >
              <Folder className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[11px] font-semibold tracking-wide text-ink-3">
                {drawer.category}
              </div>
              <div className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-ink-4">
                {drawer.drives.length > 0 ? (
                  <>
                    <HardDrive className="h-3 w-3 flex-none" />
                    <span className="truncate">{drawer.drives.join(' · ')}</span>
                  </>
                ) : (
                  <span>未关联磁盘</span>
                )}
              </div>
            </div>
            <span
              aria-hidden="true"
              className="dt-handle h-1.5 w-7 flex-none rounded-full bg-line-strong"
            />
          </div>
        </div>

        <h3 className="mt-3.5 line-clamp-1 text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
          {drawer.name}
        </h3>
        <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-relaxed text-ink-3">
          {drawer.description || drawer.summary || '尚未添加工作简介，打开抽屉可补充更多信息。'}
        </p>

        <div className="mt-4 flex items-center gap-2 pt-3 hairline-t">
          <span className="badge badge-neutral num">
            <FileText />
            {drawer.itemCount} 项
          </span>
          <span className="badge badge-neutral num">
            <Calendar />
            {drawer.dateLabel || '近期'}
          </span>
          {drawer.isAiGenerated && <span className="badge badge-accent ml-auto">AI</span>}
        </div>
      </div>
    );
  }
);
DrawerTactileCard.displayName = 'DrawerTactileCard';
