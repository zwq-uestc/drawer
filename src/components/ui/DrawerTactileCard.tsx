import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { FileTypeIcon } from '../FilePreviewModal';
import { useCursorSpotlight } from './hooks';

const FALLBACK = '#6056DB';
/** How far the drawer lid can travel (px). */
const LIMIT = 88;
const MAX_SLIPS = 3;

/** Paper tone mixed against the theme surface: porcelain in light, smoked glass in dark. */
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
  /** Preview one of the files found inside the drawer. */
  onPreviewFile?: (filePath: string) => void;
}

/**
 * A work drawer you can actually pull open.
 *
 * The lid follows your pointer 1:1 (with rubber-banding past its travel),
 * latches open with a spring when pulled past the halfway point, and springs
 * shut otherwise. Behind it sit real paper slips with the names of the most
 * recent files — click one to preview it. Hovering alone gives a small peek so
 * the affordance discovers itself. Only transforms move; nothing reflows.
 */
export const DrawerTactileCard: React.FC<DrawerTactileCardProps> = React.memo(
  ({ drawer, selected = false, index = 0, onOpen, onReveal, onAskAi, onPreviewFile }) => {
    const color = /^#[0-9a-f]{6}$/i.test(drawer.color || '') ? drawer.color : FALLBACK;
    const hasPath = (drawer.items?.length ?? 0) > 0;
    const { ref, handlers } = useCursorSpotlight<HTMLDivElement>();

    const [open, setOpen] = useState(false);
    const [dragging, setDragging] = useState(false);
    const lidRef = useRef<HTMLDivElement | null>(null);
    const drag = useRef<{ id: number; startY: number; moved: boolean; pull: number } | null>(null);
    const frame = useRef(0);

    const slips = useMemo(() => {
      const items = drawer.items ?? [];
      return [...items].sort((a, b) => (b.mtime || 0) - (a.mtime || 0)).slice(0, MAX_SLIPS);
    }, [drawer.items]);

    // Release the hand-driven offset once React has applied the latched state,
    // so the spring animates from the exact pixel where the finger left off.
    useEffect(() => {
      const el = lidRef.current;
      if (el) el.style.setProperty('--drag', '0px');
    }, [open, dragging]);

    useEffect(
      () => () => {
        if (frame.current) cancelAnimationFrame(frame.current);
      },
      []
    );

    const writePull = (px: number) => {
      const el = lidRef.current;
      if (el) el.style.setProperty('--drag', `${px.toFixed(1)}px`);
    };

    const handleLidDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      drag.current = {
        id: e.pointerId,
        startY: e.clientY,
        moved: false,
        pull: open ? LIMIT : 0,
      };
      setDragging(true);
    };

    // The drag itself is driven from window listeners: pointer capture is not
    // available everywhere (and would drop the gesture the moment the pointer
    // leaves the card), and a pull should survive leaving the window.
    useEffect(() => {
      if (!dragging) return;
      const onMove = (e: PointerEvent) => {
        const d = drag.current;
        if (!d) return;
        const dy = e.clientY - d.startY;
        if (Math.abs(dy) > 3) d.moved = true;
        let pull = (open ? LIMIT : 0) + dy;
        if (pull < 0) pull *= 0.25;
        if (pull > LIMIT) pull = LIMIT + (pull - LIMIT) * 0.22;
        d.pull = pull;
        if (!frame.current) {
          frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            if (drag.current) writePull(drag.current.pull);
          });
        }
      };
      const onUp = () => {
        const d = drag.current;
        drag.current = null;
        setDragging(false);
        if (!d) return;
        setOpen(d.moved ? d.pull > LIMIT * 0.5 : !open);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dragging, open]);

    const handleCardKey = (e: React.KeyboardEvent) => {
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
        onKeyDown={handleCardKey}
        aria-pressed={selected}
        className={`dt-card spot rise flex flex-col p-4 ${selected ? 'is-selected' : ''} ${
          open ? 'is-open' : ''
        }`}
        style={{ ['--i' as string]: index, ['--dt-r' as string]: `${((drawer.id % 5) - 2) * 0.28}deg` }}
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

        {/* the drawer: paper slips behind a lid you can pull down */}
        <div className="dt-well">
          <div className="dt-slips">
            {slips.length === 0 ? (
              <div className="dt-slip is-empty">空抽屉 · 关联文件后会出现在这里</div>
            ) : (
              slips.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  className="dt-slip"
                  style={{
                    ['--slip-r' as string]: `${i % 2 === 0 ? -0.5 : 0.45}deg`,
                    ['--slip-x' as string]: `${(i % 3) * 3}px`,
                  }}
                  title={`预览 ${item.displayName}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPreviewFile?.(item.filePath);
                  }}
                >
                  <span className="dt-slip-edge" style={{ background: color }} />
                  <FileTypeIcon type={item.fileType} className="h-3 w-3 flex-none" />
                  <span className="dt-slip-name">{item.displayName}</span>
                </button>
              ))
            )}
          </div>

          <div
            ref={lidRef}
            role="button"
            tabIndex={-1}
            aria-expanded={open}
            aria-label={`${drawer.name} 抽屉，${open ? '已拉开' : '拉开查看里面的文件'}`}
            onPointerDown={handleLidDown}
            onClick={(e) => e.stopPropagation()}
            className={`dt-lid ${dragging ? 'is-dragging' : ''}`}
          >
            <span className="dt-tab" aria-hidden="true" />
            <div className="dt-lid-body">
              <span
                className="flex h-9 w-9 flex-none items-center justify-center rounded-[11px]"
                style={{ background: sheetTone(color, 20), color }}
              >
                <Folder className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11.5px] font-semibold tracking-wide text-ink-2">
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
              <span className="dt-grip" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </div>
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
          <span className="dt-hint ml-auto text-[10.5px] text-ink-4">拉开看看</span>
          {drawer.isAiGenerated && <span className="badge badge-accent">AI</span>}
        </div>
      </div>
    );
  }
);
DrawerTactileCard.displayName = 'DrawerTactileCard';
