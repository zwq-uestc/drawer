import React, { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Network } from 'lucide-react';
import type { KnowledgeGraphData } from '@shared/types';
import { TiltCard, TiltLayer } from './TiltCard';

export interface SpatialPreviewCardProps {
  drawerCount: number;
  fileCount: number;
  onOpen: () => void;
}

interface Placed {
  id: string;
  label: string;
  kind: 'drawer' | 'other';
  color: string;
  x: number;
  y: number;
  delay: number;
}

const PALETTE = ['#6056DB', '#2F9381', '#C48420', '#CF4C5B', '#3874CB', '#8B5CF6'];

function rand(seed: number) {
  const x = Math.sin(seed * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Live miniature of the knowledge space: a tilted grid floor with drawer
 * nodes floating above it and thin links down to their files.
 * Links and nodes share one parallax layer, so tilting never tears them
 * apart; the graph is refetched whenever the workspace counts change.
 */
export const SpatialPreviewCard: React.FC<SpatialPreviewCardProps> = ({
  drawerCount,
  fileCount,
  onOpen,
}) => {
  const [graph, setGraph] = useState<KnowledgeGraphData | null>(null);

  useEffect(() => {
    let alive = true;
    void window.drawerApi
      .getKnowledgeGraph()
      .then((g) => {
        if (alive) setGraph(g);
      })
      .catch(() => {
        /* preview is decorative — stay silent on failure */
      });
    return () => {
      alive = false;
    };
  }, [drawerCount, fileCount]);

  const scene = useMemo(() => {
    if (!graph) return { nodes: [] as Placed[], edges: [] as [number, number][] };
    const drawers = graph.nodes.filter((n) => n.kind === 'drawer').slice(0, 4);
    const others = graph.nodes.filter((n) => n.kind !== 'drawer').slice(0, 16);
    const index = new Map<string, number>();
    const nodes: Placed[] = [];

    // Four fixed slots with staggered heights keep the labels from colliding.
    const SLOTS = [
      { x: 17, y: 22 },
      { x: 40, y: 36 },
      { x: 63, y: 20 },
      { x: 85, y: 34 },
    ];

    drawers.forEach((n, i) => {
      index.set(n.id, nodes.length);
      const slot = SLOTS[i % SLOTS.length];
      nodes.push({
        id: n.id,
        label: n.label,
        kind: 'drawer',
        color: n.color || PALETTE[i % PALETTE.length],
        x: slot.x,
        y: slot.y,
        delay: i * 0.5,
      });
    });

    others.forEach((n, i) => {
      index.set(n.id, nodes.length);
      nodes.push({
        id: n.id,
        label: n.label,
        kind: 'other',
        color: '#9AA3B8',
        x: 8 + rand(i + 51) * 84,
        y: 52 + rand(i + 71) * 36,
        delay: (i % 6) * 0.4,
      });
    });

    const edges: [number, number][] = [];
    for (const e of graph.edges) {
      const a = index.get(e.source);
      const b = index.get(e.target);
      if (a == null || b == null) continue;
      if (nodes[a].kind === 'other' && nodes[b].kind === 'other') continue;
      if (edges.length >= 26) break;
      edges.push([a, b]);
    }
    return { nodes, edges };
  }, [graph]);

  return (
    <TiltCard
      max={3.5}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      className="group cursor-pointer overflow-hidden"
      aria-label="打开知识空间"
    >
      <div className="relative h-[196px] w-full overflow-hidden">
        <div className="sp-glow" aria-hidden="true" />
        <div className="sp-floor" aria-hidden="true" />

        <TiltLayer depth={10} className="absolute inset-0">
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {scene.edges.map(([a, b], i) => (
              <line
                key={i}
                x1={scene.nodes[a].x}
                y1={scene.nodes[a].y}
                x2={scene.nodes[b].x}
                y2={scene.nodes[b].y}
                stroke="currentColor"
                strokeWidth="0.25"
                className="text-ink-4/40"
              />
            ))}
          </svg>

          {scene.nodes.map((n) => (
            <span
              key={n.id}
              className="sp-node absolute"
              style={{ left: `${n.x}%`, top: `${n.y}%` }}
            >
              {n.kind === 'drawer' && (
                <span
                  className="sp-halo"
                  style={{ background: n.color, animationDelay: `${n.delay}s` }}
                  aria-hidden="true"
                />
              )}
              <span
                className="sp-dot"
                style={{
                  background: n.color,
                  height: n.kind === 'drawer' ? 8 : 4,
                  width: n.kind === 'drawer' ? 8 : 4,
                  boxShadow:
                    n.kind === 'drawer'
                      ? `0 0 0 4px ${n.color}22, 0 6px 14px -6px ${n.color}`
                      : undefined,
                }}
              />
              {n.kind === 'drawer' && <span className="sp-label">{n.label}</span>}
            </span>
          ))}
        </TiltLayer>
      </div>

      <div className="flex items-center gap-2.5 px-4 py-3 hairline-t">
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[9px] bg-accent-soft text-accent">
          <Network className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold text-ink-1">知识空间</div>
          <div className="num truncate text-[11px] text-ink-4">
            {drawerCount} 个抽屉 · {fileCount} 个关联项
          </div>
        </div>
        <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full text-ink-4 transition-transform duration-320 ease-out group-hover:translate-x-0.5 group-hover:text-accent">
          <ArrowUpRight className="h-3.5 w-3.5" />
        </span>
      </div>
    </TiltCard>
  );
};
