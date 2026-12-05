import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Eye,
  FolderOpen,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type { GraphNode, KnowledgeGraphData } from '@shared/types';

const KIND_COLORS: Record<GraphNode['kind'], string> = {
  drawer: '#6459DD',
  file: '#217767',
  directory: '#3874CB',
  drive: '#5A6274',
};

const KIND_LABEL: Record<GraphNode['kind'], string> = {
  drawer: '虚拟工作抽屉',
  file: '关联文件',
  directory: '原始目录',
  drive: '本地磁盘',
};

interface Props {
  onOpenDrawer: (id: number) => void;
  onPreview: (filePath: string) => void;
}

interface Placed extends GraphNode {
  x: number;
  y: number;
}

const MAX_DRAWERS = 14;
const MAX_FILES_PER_DRAWER = 6;
const MAX_DIRS = 18;
const MAX_DRIVES = 8;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2;

function clamp(v: number, min: number, max: number) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Knowledge space: a pannable / zoomable perspective star map.
 * Drawers are glowing planets, their files orbit them, directories and drives
 * form the outer rings. Hovering any node lights the whole cross-drive chain.
 */
export const GraphView: React.FC<Props> = ({ onOpenDrawer, onPreview }) => {
  const [graph, setGraph] = useState<KnowledgeGraphData>({ nodes: [], edges: [] });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selected, setSelected] = useState<GraphNode | null>(null);
  const [zoomLabel, setZoomLabel] = useState(80);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const view = useRef({ x: 0, y: 0, z: 0.8 });
  const frame = useRef(0);
  const moved = useRef(false);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  const paint = useCallback(() => {
    frame.current = 0;
    const el = worldRef.current;
    if (!el) return;
    const { x, y, z } = view.current;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${z.toFixed(3)})`;
  }, []);

  const schedule = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  }, [paint]);

  const centre = useCallback(() => {
    const box = containerRef.current;
    if (!box) return;
    view.current.x = box.clientWidth / 2;
    view.current.y = box.clientHeight / 2;
    view.current.z = clamp(
      Math.min(box.clientWidth / 1750, box.clientHeight / 1060),
      0.34,
      1
    );
    moved.current = false;
    setZoomLabel(Math.round(view.current.z * 100));
    schedule();
  }, [schedule]);

  const loadGraph = useCallback(async () => {
    const data = await window.drawerApi.getKnowledgeGraph();
    setGraph(data);
  }, []);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    centre();
    const box = containerRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!moved.current) centre();
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, [centre]);

  // The first non-empty graph needs a fresh fit: on mount the canvas may still
  // have been measured before the layout settled.
  const didFit = useRef(false);
  useEffect(() => {
    if (didFit.current || graph.nodes.length === 0) return;
    didFit.current = true;
    centre();
  }, [graph.nodes.length, centre]);

  useEffect(
    () => () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    },
    []
  );

  // Wheel zoom around the cursor — non-passive so the page never scrolls.
  useEffect(() => {
    const box = containerRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = box.getBoundingClientRect();
      const cx = e.clientX - r.left;
      const cy = e.clientY - r.top;
      const { x, y, z } = view.current;
      const nz = clamp(z * (e.deltaY < 0 ? 1.1 : 0.9), MIN_ZOOM, MAX_ZOOM);
      view.current.x = cx - (cx - x) * (nz / z);
      view.current.y = cy - (cy - y) * (nz / z);
      view.current.z = nz;
      moved.current = true;
      setZoomLabel(Math.round(nz * 100));
      schedule();
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [schedule]);

  const zoomBy = (factor: number) => {
    const box = containerRef.current;
    if (!box) return;
    const cx = box.clientWidth / 2;
    const cy = box.clientHeight / 2;
    const { x, y, z } = view.current;
    const nz = clamp(z * factor, MIN_ZOOM, MAX_ZOOM);
    view.current.x = cx - (cx - x) * (nz / z);
    view.current.y = cy - (cy - y) * (nz / z);
    view.current.z = nz;
    moved.current = true;
    setZoomLabel(Math.round(nz * 100));
    schedule();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.space-node, .space-info, .space-zoom')) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add('is-panning');
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    view.current.x += e.clientX - d.x;
    view.current.y += e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    moved.current = true;
    schedule();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    e.currentTarget.classList.remove('is-panning');
  };

  /* ---------------- layout ---------------- */
  const layout = useMemo(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const adj = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      if (!adj.has(e.source)) adj.set(e.source, new Set());
      if (!adj.has(e.target)) adj.set(e.target, new Set());
      adj.get(e.source)!.add(e.target);
      adj.get(e.target)!.add(e.source);
    }

    const drawers = graph.nodes.filter((n) => n.kind === 'drawer').slice(0, MAX_DRAWERS);
    const files: GraphNode[] = [];
    const seen = new Set<string>();
    const filesOf = new Map<string, GraphNode[]>();
    for (const d of drawers) {
      const near = Array.from(adj.get(d.id) ?? [])
        .map((id) => byId.get(id))
        .filter((n): n is GraphNode => Boolean(n) && n!.kind === 'file')
        .slice(0, MAX_FILES_PER_DRAWER);
      filesOf.set(d.id, near);
      for (const f of near) {
        if (seen.has(f.id)) continue;
        seen.add(f.id);
        files.push(f);
      }
    }
    const dirs = graph.nodes.filter((n) => n.kind === 'directory').slice(0, MAX_DIRS);
    const drives = graph.nodes.filter((n) => n.kind === 'drive').slice(0, MAX_DRIVES);

    const placed: Placed[] = [];
    const place = (n: GraphNode, x: number, y: number) => placed.push({ ...n, x, y });

    drawers.forEach((d, i) => {
      const a = (i / Math.max(1, drawers.length)) * Math.PI * 2 - Math.PI / 2;
      const dx = Math.cos(a) * 380;
      const dy = Math.sin(a) * 240;
      place(d, dx, dy);
      const own = filesOf.get(d.id) ?? [];
      own.forEach((f, j) => {
        const spread = (j - (own.length - 1) / 2) * 0.36;
        place(f, dx + Math.cos(a + spread) * 138, dy + Math.sin(a + spread) * 106);
      });
    });
    dirs.forEach((n, i) => {
      const a = (i / Math.max(1, dirs.length)) * Math.PI * 2 + 0.2;
      place(n, Math.cos(a) * 660, Math.sin(a) * 400);
    });
    drives.forEach((n, i) => {
      const a = (i / Math.max(1, drives.length)) * Math.PI * 2 + 0.6;
      place(n, Math.cos(a) * 860, Math.sin(a) * 520);
    });

    const map = new Map(placed.map((n) => [n.id, n]));
    const edges = graph.edges
      .filter((e) => map.has(e.source) && map.has(e.target))
      .map((e) => ({ s: map.get(e.source)!, t: map.get(e.target)!, id: `${e.source}-${e.target}` }));

    return {
      nodes: placed,
      edges,
      hidden: graph.nodes.length - placed.length,
    };
  }, [graph]);

  const focusId = hoveredId ?? selected?.id ?? null;

  const connected = useMemo(() => {
    if (!focusId) return null;
    const set = new Set<string>([focusId]);
    for (let hop = 0; hop < 3; hop++) {
      for (const e of graph.edges) {
        if (set.has(e.source)) set.add(e.target);
        if (set.has(e.target)) set.add(e.source);
      }
    }
    return set;
  }, [focusId, graph.edges]);

  const handleNodeClick = (n: GraphNode) => {
    setSelected(n);
    if (n.kind === 'drawer' && n.drawerId) onOpenDrawer(n.drawerId);
    else if ((n.kind === 'file' || n.kind === 'directory') && n.path) onPreview(n.path);
  };

  return (
    <div className="stage px-[30px] pb-[30px] pt-[22px]">
      {/* Immersive full-bleed canvas with floating glass control islands */}
      <div className="card relative h-full overflow-hidden p-0">
        {graph.nodes.length === 0 ? (
          <div className="flex h-full items-center justify-center px-8 text-center text-[12.5px] text-ink-4">
            暂无工作抽屉关联数据，创建或发现工作抽屉后将自动生成跨目录知识空间。
          </div>
        ) : (
          <div
            ref={containerRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className="space h-full w-full"
          >
            {/* title + legend island */}
            <div className="glass pointer-events-none absolute left-4 top-4 z-10 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-full px-4 py-2 text-[11.5px] text-ink-3">
              <span className="text-[12.5px] font-semibold text-ink-1">知识空间</span>
              {(['drawer', 'file', 'directory', 'drive'] as const).map((kind) => (
                <span key={kind} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: KIND_COLORS[kind] }}
                  />
                  {KIND_LABEL[kind]}
                </span>
              ))}
              {layout.hidden > 0 && (
                <span className="num text-ink-4">已隐藏 {layout.hidden} 个低关联节点</span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void loadGraph()}
              className="glass absolute right-4 top-4 z-10 inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] text-ink-2 transition-colors duration-200 hover:text-ink-1"
            >
              <RefreshCw className="h-3.5 w-3.5" /> 刷新图谱
            </button>

            <div ref={worldRef} className="space-world">
              <div className="space-grid" aria-hidden="true" />

              <svg
                className="pointer-events-none absolute left-0 top-0 overflow-visible"
                width="1"
                height="1"
                aria-hidden="true"
              >
                {layout.edges.map((e) => {
                  const lit = connected ? connected.has(e.s.id) && connected.has(e.t.id) : false;
                  const dim = connected != null && !lit;
                  const cx = (e.s.x + e.t.x) / 2;
                  const cy = (e.s.y + e.t.y) / 2;
                  return (
                    <path
                      key={e.id}
                      d={`M ${e.s.x} ${e.s.y} Q ${cx * 0.86} ${cy * 0.86} ${e.t.x} ${e.t.y}`}
                      className={`space-edge ${lit ? 'is-lit' : ''} ${dim ? 'is-dim' : ''}`}
                    />
                  );
                })}
              </svg>

              {layout.nodes.map((n) => {
                const dim = connected != null && !connected.has(n.id);
                const color = n.kind === 'drawer' ? n.color || KIND_COLORS.drawer : KIND_COLORS[n.kind];
                const size =
                  n.kind === 'drawer' ? 20 : n.kind === 'drive' ? 15 : n.kind === 'directory' ? 12 : 7;
                const showTag =
                  n.kind !== 'file' || hoveredId === n.id || selected?.id === n.id;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onPointerEnter={() => setHoveredId(n.id)}
                    onPointerLeave={() => setHoveredId((prev) => (prev === n.id ? null : prev))}
                    onClick={() => handleNodeClick(n)}
                    className={`space-node ${dim ? 'is-dim' : ''}`}
                    style={{ left: n.x, top: n.y }}
                    title={n.meta || n.label}
                  >
                    <span
                      className="space-orb"
                      style={{
                        height: size,
                        width: size,
                        background: n.kind === 'directory' ? 'transparent' : color,
                        border: n.kind === 'directory' ? `2px solid ${color}` : undefined,
                        borderRadius: n.kind === 'drive' ? 5 : 999,
                        boxShadow:
                          n.kind === 'drawer'
                            ? `0 0 0 6px ${color}24, 0 0 26px ${color}88`
                            : undefined,
                      }}
                    />
                    {showTag && <span className="space-tag">{n.label}</span>}
                  </button>
                );
              })}
            </div>

            {/* zoom pill */}
            <div className="space-zoom glass">
              <button
                type="button"
                onClick={() => zoomBy(0.9)}
                className="btn btn-icon btn-xs btn-ghost"
                aria-label="缩小"
              >
                <Minus />
              </button>
              <span className="num w-11 text-center text-[11.5px] text-ink-3">{zoomLabel}%</span>
              <button
                type="button"
                onClick={() => zoomBy(1.1)}
                className="btn btn-icon btn-xs btn-ghost"
                aria-label="放大"
              >
                <Plus />
              </button>
              <button
                type="button"
                onClick={centre}
                className="btn btn-icon btn-xs btn-ghost"
                aria-label="重置视图"
                title="重置视图"
              >
                <Maximize2 />
              </button>
            </div>

            <div className="glass pointer-events-none absolute bottom-4 right-4 z-10 hidden items-center gap-2 rounded-full px-3.5 py-2 text-[11.5px] text-ink-4 lg:flex">
              <Sparkles className="h-3.5 w-3.5 flex-none text-accent" />
              拖拽平移 · 滚轮缩放 · 悬停点亮整条链路
            </div>

            {/* sliding glass info card */}
            {selected && (
              <aside className="space-info glass">
                <div className="flex items-start gap-2.5">
                  <span
                    className="mt-1 h-3 w-3 flex-none rounded-full"
                    style={{
                      background:
                        selected.kind === 'drawer'
                          ? selected.color || KIND_COLORS.drawer
                          : KIND_COLORS[selected.kind],
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-4">
                      {KIND_LABEL[selected.kind]}
                    </div>
                    <div className="mt-0.5 break-words text-[14px] font-semibold leading-snug text-ink-1">
                      {selected.label}
                    </div>
                    {selected.meta && (
                      <div className="mt-1 text-[11.5px] text-ink-3">{selected.meta}</div>
                    )}
                    {selected.path && (
                      <div className="mt-1.5 break-all font-mono text-[10.5px] text-ink-4">
                        {selected.path}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  {selected.kind === 'drawer' && selected.drawerId && (
                    <button
                      type="button"
                      onClick={() => onOpenDrawer(selected.drawerId!)}
                      className="btn btn-xs btn-primary"
                    >
                      <ArrowUpRight /> 进入抽屉
                    </button>
                  )}
                  {selected.path && (
                    <>
                      <button
                        type="button"
                        onClick={() => onPreview(selected.path!)}
                        className="btn btn-xs btn-secondary"
                      >
                        <Eye /> 预览
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.drawerApi.showInFolder(selected.path!)}
                        className="btn btn-xs btn-secondary"
                      >
                        <FolderOpen /> 打开目录
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelected(null)}
                    className="btn btn-xs btn-ghost ml-auto"
                  >
                    收起
                  </button>
                </div>
              </aside>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
