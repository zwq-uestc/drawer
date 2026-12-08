import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Calendar,
  ChevronDown,
  ChevronRight,
  Dices,
  FileText,
  FolderPlus,
  HardDrive,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { AIModelConfig, DashboardStats, ScanProgressEvent, WorkDrawer, WorkPulseSettings } from '@shared/types';
import { DrawerDetailPanel } from '../components/DrawerDetailPanel';
import { DrawerFormModal } from '../components/DrawerFormModal';
import { FullDiskScanPanel } from '../components/FullDiskScanPanel';
import { ActivityMatrix } from '../components/ui/ActivityMatrix';
import type { MatrixRow } from '../components/ui/ActivityMatrix';
import { DrawerTactileCard } from '../components/ui/DrawerTactileCard';
import { LiquidSurface } from '../components/ui/LiquidGlass';
import { MagneticButton } from '../components/ui/MagneticButton';
import { Segmented } from '../components/ui/Segmented';
import type { SegOption } from '../components/ui/Segmented';
import { SpatialPreviewCard } from '../components/ui/SpatialPreviewCard';
import { SpotlightCard } from '../components/ui/SpotlightCard';

const QUICK_AI_PROMPTS = [
  '我以前做过哪些软件开发项目？',
  '帮我找到上一次的客户报价单',
  '帮我梳理所有尚未归档的工作，先给抽屉建议',
];

const VIEW_SEG: SegOption<'grid' | 'timeline'>[] = [
  { id: 'grid', label: '画廊', icon: <LayoutGrid /> },
  { id: 'timeline', label: '时间轴', icon: <Calendar /> },
];

const ALL_TAB = '\0all';
const INITIAL_WEEKS = 26;
const MAX_ACTIVITY_CATEGORIES = 8;
const WEEK_MS = 7 * 24 * 3600 * 1000;
const PALETTE = ['#6056DB', '#2F9381', '#C48420', '#CF4C5B', '#3874CB', '#8B5CF6'];

interface Props {
  drawers: WorkDrawer[];
  stats: DashboardStats;
  categories: string[];
  showOtherDrawerCategories: boolean;
  workPulse: WorkPulseSettings | null;
  activeModel: AIModelConfig | null;
  scanProgress: ScanProgressEvent | null;
  selectedDrawerId: number | null;
  onSelectDrawer: (id: number | null) => void;
  onRefreshAll: () => Promise<void>;
  onAskAi: (prompt: string) => void;
  onStartAiInventory: (rescanDrives?: string[]) => void;
  onGoDiscovery: () => void;
  onGoSettings: () => void;
  onGoGraph: () => void;
  onGoSearch: () => void;
  onPreview: (filePath: string) => void;
  onNotify: (msg: string) => void;
}

function monthLabel(ts: number) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月`;
}

function rangeLabel(ts: number) {
  const a = new Date(ts);
  const b = new Date(ts + WEEK_MS - 24 * 3600 * 1000);
  return `${a.getMonth() + 1}月${a.getDate()}日 – ${b.getMonth() + 1}月${b.getDate()}日`;
}

export const DrawersView: React.FC<Props> = ({
  drawers,
  stats,
  categories,
  showOtherDrawerCategories,
  workPulse,
  activeModel,
  scanProgress,
  selectedDrawerId,
  onSelectDrawer,
  onRefreshAll,
  onAskAi,
  onStartAiInventory,
  onGoDiscovery,
  onGoSettings,
  onGoGraph,
  onGoSearch,
  onPreview,
  onNotify,
}) => {
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState(ALL_TAB);
  const [showArchived, setShowArchived] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editingDrawer, setEditingDrawer] = useState<WorkDrawer | null>(null);
  const [quickPrompt, setQuickPrompt] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [view, setView] = useState<'grid' | 'timeline'>('grid');
  const [dragOver, setDragOver] = useState(false);
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => new Set());
  const [weeks, setWeeks] = useState(INITIAL_WEEKS);
  const [pickedCell, setPickedCell] = useState<{ row: string; weeksAgo: number } | null>(null);
  const pickedColumn = pickedCell ? weeks - 1 - pickedCell.weeksAgo : -1;

  const handleColumnCountChange = useCallback((count: number) => {
    setWeeks(count);
    setPickedCell((previous) => previous && previous.weeksAgo < count ? previous : null);
  }, []);

  const tabs = useMemo(() => {
    const otherCategories = showOtherDrawerCategories ? drawers.map((drawer) => drawer.category || '未分类') : [];
    const labels = [...new Set([...categories, ...otherCategories])];
    return [ALL_TAB, ...labels.filter((label) => label && label !== ALL_TAB)];
  }, [categories, drawers, showOtherDrawerCategories]);

  /* ---- activity matrix: one column per visible week ---- */
  const matrix = useMemo(() => {
    const now = Date.now();
    const start = now - weeks * WEEK_MS;
    const byCat = new Map<string, { color: string; cells: number[]; total: number }>();
    const all = { cells: new Array<number>(weeks).fill(0), total: 0 };
    /** Which drawers contributed to a given `${rowKey}:${week}` cell. */
    const cellDrawers = new Map<string, Set<number>>();

    const bump = (
      rowKey: string,
      row: { cells: number[]; total: number },
      ts: number,
      weight: number,
      drawerId: number
    ) => {
      const idx = Math.floor((ts - start) / WEEK_MS);
      if (idx < 0 || idx >= weeks) return;
      row.cells[idx] += weight;
      row.total += weight;
      const key = `${rowKey}:${idx}`;
      let set = cellDrawers.get(key);
      if (!set) {
        set = new Set<number>();
        cellDrawers.set(key, set);
      }
      set.add(drawerId);
    };

    for (const d of drawers) {
      const key = d.category || '未分类';
      let row = byCat.get(key);
      if (!row) {
        row = {
          color: d.color || PALETTE[byCat.size % PALETTE.length],
          cells: new Array<number>(weeks).fill(0),
          total: 0,
        };
        byCat.set(key, row);
      }
      const items = d.items ?? [];
      if (items.length > 0) {
        for (const it of items) {
          const ts = it.mtime || Date.parse(it.addedAt);
          if (!ts || Number.isNaN(ts)) continue;
          bump(key, row, ts, 1, d.id);
          bump(ALL_TAB, all, ts, 1, d.id);
        }
      } else {
        const ts = Date.parse(d.updatedAt || d.createdAt);
        if (!ts || Number.isNaN(ts)) continue;
        const weight = Math.max(1, d.itemCount);
        bump(key, row, ts, weight, d.id);
        bump(ALL_TAB, all, ts, weight, d.id);
      }
    }

    for (const category of workPulse?.categories ?? categories) {
      if (!workPulse && byCat.size >= MAX_ACTIVITY_CATEGORIES) break;
      if (!category || category === ALL_TAB || byCat.has(category)) continue;
      byCat.set(category, {
        color: PALETTE[byCat.size % PALETTE.length],
        cells: new Array<number>(weeks).fill(0),
        total: 0,
      });
    }

    const rowCategories = workPulse
      ? [...new Set(workPulse.categories)]
      : [...byCat.entries()]
          .sort(([, left], [, right]) => right.total - left.total)
          .slice(0, MAX_ACTIVITY_CATEGORIES)
          .map(([label]) => label);
    const rows: MatrixRow[] = [];
    if (workPulse?.showAll ?? true) {
      rows.push({ key: ALL_TAB, label: '全部', color: '#6056DB', ...all });
    }
    for (const label of rowCategories) {
      const row = byCat.get(label);
      if (label !== ALL_TAB && row) rows.push({ key: label, label, ...row });
    }

    const columns: string[] = [];
    const ranges: string[] = [];
    let lastMonth = '';
    for (let i = 0; i < weeks; i++) {
      const ts = start + i * WEEK_MS;
      const m = monthLabel(ts);
      columns.push(m === lastMonth ? '' : m);
      lastMonth = m;
      ranges.push(rangeLabel(ts));
    }
    return { rows, columns, ranges, cellDrawers };
  }, [categories, drawers, weeks, workPulse]);

  useEffect(() => {
    const hasPulseRow = (key: string) => matrix.rows.some((row) => row.key === key);
    setActiveTab((previous) => tabs.includes(previous) || hasPulseRow(previous) ? previous : ALL_TAB);
    setPickedCell((previous) => previous && hasPulseRow(previous.row) ? previous : null);
  }, [tabs, matrix.rows]);

  const filteredDrawers = useMemo(() => {
    const q = query.trim().toLowerCase();
    const cellSet = pickedCell
      ? matrix.cellDrawers.get(`${pickedCell.row}:${pickedColumn}`)
      : undefined;
    return drawers.filter((d) => {
      if (!showArchived && d.status === 'archived') return false;
      if (activeTab !== ALL_TAB && (d.category || '未分类') !== activeTab) return false;
      if (pickedCell && !cellSet?.has(d.id)) return false;
      if (!q) return true;
      const hay = [
        d.name,
        d.category,
        d.description,
        d.summary,
        d.tags.join(' '),
        ...(d.items?.map((i) => `${i.displayName} ${i.filePath}`) ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [drawers, activeTab, query, showArchived, pickedCell, pickedColumn, matrix]);

  const selectedDrawer = useMemo(
    () => drawers.find((d) => d.id === selectedDrawerId) ?? null,
    [drawers, selectedDrawerId]
  );

  /* ---- timeline grouping ---- */
  const timelineGroups = useMemo(() => {
    const map = new Map<string, WorkDrawer[]>();
    for (const d of filteredDrawers) {
      const ts = Date.parse(d.updatedAt || d.createdAt);
      const label = Number.isNaN(ts)
        ? '更早'
        : `${new Date(ts).getFullYear()} 年 ${new Date(ts).getMonth() + 1} 月`;
      const arr = map.get(label);
      if (arr) arr.push(d);
      else map.set(label, [d]);
    }
    return Array.from(map.entries()).map(([label, items]) => ({ label, items }));
  }, [filteredDrawers]);

  const toggleGroup = (label: string) => {
    setClosedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const res = await window.drawerApi.seedSampleWorkspace();
      await onRefreshAll();
      onNotify(`已创建并扫描示例工作区（${res.drawerCount} 个虚拟抽屉 + 待归档文件）`);
    } finally {
      setSeeding(false);
    }
  };

  const handleQuickAskSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickPrompt.trim()) return;
    onAskAi(quickPrompt.trim());
    setQuickPrompt('');
  };

  /** 「随手一翻」— rediscover a drawer you forgot about. */
  const handleLucky = () => {
    const pool = filteredDrawers.length > 0 ? filteredDrawers : drawers;
    if (pool.length === 0) {
      onNotify('还没有抽屉可翻，先新建一个吧');
      return;
    }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    onSelectDrawer(pick.id);
    onNotify(`随手翻到了「${pick.name}」`);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    const paths = files
      .map((f) => {
        try {
          return window.drawerApi.getDroppedFilePath(f);
        } catch {
          return '';
        }
      })
      .filter(Boolean);
    if (paths.length === 0) {
      onNotify('无法识别拖入的路径，请使用「新建抽屉」手动关联');
      return;
    }
    const first = paths[0];
    const name = first.split(/[\\/]/).filter(Boolean).pop() || '新抽屉';
    try {
      const saved = await window.drawerApi.createDrawer({
        name,
        category: categories[0] ?? '未分类',
        description: `由拖入的路径创建：${first}`,
        items: paths.map((p) => ({ filePath: p, itemType: 'folder' as const })),
      });
      await onRefreshAll();
      onSelectDrawer(saved.id);
      onNotify(`已为「${saved.name}」创建抽屉并关联 ${paths.length} 个路径`);
    } catch {
      onNotify('创建抽屉失败，请重试');
    }
  };

  const indexStatusLabel =
    stats.indexStatus === 'scanning'
      ? '正在建立索引'
      : stats.indexStatus === 'ready'
      ? '索引已就绪'
      : '等待首次扫描';

  const statusLine = `已归档 ${stats.drawerCount} 个抽屉 · ${stats.associatedFileCount} 项资料 · ${stats.unarchivedWorkCount} 个工作文件待归档`;

  return (
    <div className="stage">
      <div className="stage-scroll">
        <div className="stage-inner">
          {/* ---------------- gallery header ---------------- */}
          <header className="page-head">
            <div>
              <div className="page-eyebrow">Personal work archive</div>
              <h1 className="page-title serif">工作抽屉</h1>
              <svg
                className="squiggle"
                viewBox="0 0 132 10"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M2 6.5c9-6 16 4 25-1s16 4 25-1 16 4 25-1 16 4 25-1 16 4 27-1" />
              </svg>
              <p className="page-sub">{statusLine}</p>
            </div>
            <div className="flex flex-none items-center gap-2">
              <button
                type="button"
                onClick={handleLucky}
                className="btn btn-secondary lucky"
                title="随机翻开一个抽屉，找回被遗忘的工作"
              >
                <Dices /> 随手一翻
              </button>
              <button type="button" onClick={onGoDiscovery} className="btn btn-secondary">
                <FolderPlus /> 扫描发现
              </button>
              <MagneticButton
                type="button"
                onClick={() => {
                  setEditingDrawer(null);
                  setFormOpen(true);
                }}
                className="btn btn-primary"
              >
                <Plus /> 新建抽屉
              </MagneticButton>
            </div>
          </header>

          {/* ---------------- floating command bar ---------------- */}
          <div className="cmd glass mt-6">
            <Search className="h-4 w-4 flex-none text-ink-4" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索工作、项目名称、文件、路径或标签…"
              aria-label="搜索工作抽屉"
            />
            {query.trim() && (
              <button
                type="button"
                onClick={() => onAskAi(query.trim())}
                className="btn btn-xs btn-ghost"
                title="把这句话交给 AI 助手"
              >
                <Sparkles /> 问 AI
              </button>
            )}
            <button
              type="button"
              onClick={onGoSearch}
              className="btn btn-sm btn-secondary"
              title="前往全局检索"
            >
              全局检索 <ArrowUpRight />
            </button>
          </div>

          {/* ---------------- asymmetric bento ---------------- */}
          <section className="bento mt-4">
            <SpotlightCard className="flex flex-col self-stretch p-5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
                    工作脉搏
                  </div>
                  {matrix.rows.length > 0 && (
                    <div className="mt-0.5 text-[12px] text-ink-3">
                      近 {weeks} 周各分类的资料活跃分布
                    </div>
                  )}
                </div>
                <div className="flex flex-none items-start gap-3">
                  <div className="stamp" style={{ ['--stamp-r' as string]: '-2.2deg' }}>
                    <div className="stat-value">{stats.drawerCount}</div>
                    <div className="stat-label">抽屉</div>
                  </div>
                  <div className="stamp" style={{ ['--stamp-r' as string]: '1.6deg' }}>
                    <div className="stat-value">{stats.associatedFileCount}</div>
                    <div className="stat-label">关联文件</div>
                  </div>
                  <div className="stamp" style={{ ['--stamp-r' as string]: '-1.1deg' }}>
                    <div className="stat-value">{stats.unarchivedWorkCount}</div>
                    <div className="stat-label">待归档</div>
                  </div>
                </div>
              </div>

              {matrix.rows.length === 0 ? (
                <div className="mt-4 flex flex-1 items-center">
                  <button type="button" className="btn btn-sm btn-secondary" onClick={onGoSettings}>
                    设置工作脉搏显示行
                  </button>
                </div>
              ) : (
                <div className="mt-4 flex flex-1">
                  <ActivityMatrix
                    rows={matrix.rows}
                    columns={matrix.columns}
                    ranges={matrix.ranges}
                    onColumnCountChange={handleColumnCountChange}
                    activeRowKey={activeTab}
                    onSelectRow={(key) => setActiveTab(key === activeTab ? ALL_TAB : key)}
                    pickedCell={pickedCell && { row: pickedCell.row, col: pickedColumn }}
                    onSelectCell={(row, col) => {
                      const weeksAgo = weeks - 1 - col;
                      setPickedCell((previous) =>
                        previous?.row === row && previous.weeksAgo === weeksAgo ? null : { row, weeksAgo }
                      );
                    }}
                  />
                </div>
              )}

              <div className="mt-4 flex items-center gap-2 pt-3 hairline-t">
                <span
                  className={`h-1.5 w-1.5 flex-none rounded-full ${
                    stats.indexStatus === 'scanning'
                      ? 'animate-breathe bg-warn'
                      : stats.indexStatus === 'ready'
                      ? 'bg-positive'
                      : 'bg-ink-4'
                  }`}
                />
                <span className="text-[12px] text-ink-3">{indexStatusLabel}</span>
                <span className="num ml-auto text-[12px] text-ink-4">
                  本地索引 {stats.indexedFileCount} 个文件
                </span>
              </div>
            </SpotlightCard>

            <div className="bento-side">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!dragOver) setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                className={`dropzone ${dragOver ? 'is-drag' : ''}`}
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-[12px] bg-accent-soft text-accent">
                  <Upload className="h-4 w-4" />
                </span>
                <div className="text-[13px] font-semibold text-ink-1">拖入文件夹归档</div>
                <div className="text-[11.5px] leading-relaxed text-ink-4">
                  松手即新建抽屉并关联路径，或
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingDrawer(null);
                    setFormOpen(true);
                  }}
                  className="btn btn-xs btn-secondary"
                >
                  <Plus /> 新建抽屉
                </button>
              </div>

              <SpatialPreviewCard
                drawerCount={stats.drawerCount}
                fileCount={stats.associatedFileCount}
                onOpen={onGoGraph}
              />
            </div>
          </section>

          {/* ---------------- toolbar ---------------- */}
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" role="tablist" aria-label="工作分类">
              {tabs.map((tab) => {
                const active = tab === activeTab;
                return (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    className={`chip tape ${active ? 'is-active' : ''}`}
                  >
                    {tab === ALL_TAB ? '全部' : tab}
                  </button>
                );
              })}
              {pickedCell && (
                <button
                  type="button"
                  onClick={() => setPickedCell(null)}
                  className="chip is-active"
                  title="清除时间段筛选"
                >
                  {matrix.ranges[pickedColumn] ?? '所选时间段'}
                  <X />
                </button>
              )}
            </div>

            <div className="flex flex-none items-center gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink-3">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                  className="h-3.5 w-3.5 accent-accent"
                />
                显示已归档
              </label>

              <Segmented
                options={VIEW_SEG}
                value={view}
                onChange={setView}
                ariaLabel="视图切换"
              />
            </div>
          </div>

          {/* ---------------- body ---------------- */}
          {drawers.length === 0 ? (
            <div className="mt-5 space-y-4">
              <FullDiskScanPanel
                activeModel={activeModel}
                scanProgress={scanProgress}
                onRefreshAll={onRefreshAll}
                onStartAiInventoryInAssistant={onStartAiInventory}
                onGoSettings={onGoSettings}
                onPreview={onPreview}
                onNotify={onNotify}
              />

              <div className="card-quiet flex flex-wrap items-center gap-3 p-4">
                <div className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-ink-3">
                  暂时不想扫描全盘？也可以只关联特定文件夹，或先生成一个本地示例工作区来熟悉界面。
                </div>
                <div className="flex flex-none items-center gap-2">
                  <button type="button" onClick={onGoDiscovery} className="btn btn-sm btn-secondary">
                    <FolderPlus /> 选择指定目录
                  </button>
                  <button
                    type="button"
                    onClick={handleSeedDemo}
                    disabled={seeding}
                    className="btn btn-sm btn-secondary"
                  >
                    <RefreshCw className={seeding ? 'animate-spin' : ''} />
                    {seeding ? '正在创建…' : '生成示例工作区'}
                  </button>
                </div>
              </div>
            </div>
          ) : filteredDrawers.length === 0 ? (
            <div className="empty mt-5">
              <strong>没有找到匹配的工作</strong>
              <span>试试更短的关键词，或切换到「全部」查看所有抽屉。</span>
            </div>
          ) : view === 'grid' ? (
            <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {filteredDrawers.map((d, i) => (
                <DrawerTactileCard
                  key={d.id}
                  drawer={d}
                  index={i}
                  selected={d.id === selectedDrawerId}
                  onOpen={() => onSelectDrawer(d.id === selectedDrawerId ? null : d.id)}
                  onReveal={() => {
                    const first = d.items?.[0];
                    if (!first) return;
                    void window.drawerApi.showInFolder(first.filePath);
                  }}
                  onAskAi={() =>
                    onAskAi(`请帮我梳理工作抽屉「${d.name}」（ID: ${d.id}）的现状，并给出下一步建议。`)
                  }
                  onPreviewFile={onPreview}
                />
              ))}
            </div>
          ) : (
            <div className="mt-5 space-y-6">
              {timelineGroups.map((group) => {
                const closed = closedGroups.has(group.label);
                return (
                  <section key={group.label}>
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.label)}
                      className="group flex items-center gap-2 text-left"
                      aria-expanded={!closed}
                    >
                      <span className="flex h-5 w-5 items-center justify-center rounded-full text-ink-4 transition-transform duration-200 ease-out group-hover:text-ink-2">
                        {closed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                      </span>
                      <span className="text-[12.5px] font-semibold text-ink-2">{group.label}</span>
                      <span className="num text-[11.5px] text-ink-4">{group.items.length}</span>
                    </button>

                    {!closed && (
                      <div className="tl mt-2 space-y-1.5">
                        {group.items.map((d) => (
                          <div
                            key={d.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => onSelectDrawer(d.id === selectedDrawerId ? null : d.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onSelectDrawer(d.id === selectedDrawerId ? null : d.id);
                              }
                            }}
                            className="row tl-row card flex cursor-pointer items-center gap-3 px-4 py-3"
                          >
                            <span className="tl-node" aria-hidden="true" />
                            <span
                              className="h-2 w-2 flex-none rounded-full"
                              style={{ background: d.color || '#6056DB' }}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="row-title truncate text-[13.5px] font-semibold text-ink-2">
                                {d.name}
                              </div>
                              <div className="mt-0.5 truncate text-[12px] text-ink-4">
                                {d.category} · {d.description || d.summary || '暂无简介'}
                              </div>
                            </div>
                            <span className="badge badge-neutral num flex-none">
                              <FileText />
                              {d.itemCount}
                            </span>
                            {d.drives.length > 0 && (
                              <span className="badge badge-neutral hidden flex-none sm:inline-flex">
                                <HardDrive />
                                {d.drives.join(' · ')}
                              </span>
                            )}
                            <div className="row-actions flex flex-none items-center gap-1">
                              <button
                                type="button"
                                title="打开详情"
                                aria-label="打开详情"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectDrawer(d.id);
                                }}
                                className="btn btn-icon btn-xs btn-secondary"
                              >
                                <ArrowUpRight />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}

          {/* ---------------- AI invite ---------------- */}
          <LiquidSurface spot className="mt-9 p-5">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 flex-none items-center justify-center rounded-[12px] bg-accent-soft text-accent">
                <Sparkles className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
                  让 AI 帮你找回散落的工作
                </h2>
                <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">
                  可以检索本机文件、梳理未归档内容，或让 AI 为一项新工作整理抽屉建议。
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              {QUICK_AI_PROMPTS.map((prompt) => (
                <button
                  type="button"
                  key={prompt}
                  onClick={() => onAskAi(prompt)}
                  className="chip"
                >
                  {prompt}
                  <ArrowUpRight />
                </button>
              ))}
            </div>

            <form onSubmit={handleQuickAskSubmit} className="cmd glass mt-4">
              <Sparkles className="h-4 w-4 flex-none text-accent" />
              <input
                value={quickPrompt}
                onChange={(e) => setQuickPrompt(e.target.value)}
                placeholder="直接问 AI，例如：帮我找去年和星辰科技有关的报价和合同…"
                aria-label="向 AI 工作助手提问"
              />
              <button
                type="submit"
                disabled={!quickPrompt.trim()}
                className="btn btn-icon btn-sm btn-primary"
                aria-label="发送问题"
              >
                <ArrowUpRight />
              </button>
            </form>
          </LiquidSurface>
        </div>
      </div>

      {selectedDrawer && (
        <aside className="side-panel">
          <DrawerDetailPanel
            drawer={selectedDrawer}
            allDrawers={drawers}
            onClose={() => onSelectDrawer(null)}
            onEdit={(d) => {
              setEditingDrawer(d);
              setFormOpen(true);
            }}
            onUpdated={async (d) => {
              await onRefreshAll();
              onSelectDrawer(d.id);
            }}
            onDeleted={async () => {
              onSelectDrawer(null);
              await onRefreshAll();
            }}
            onPreview={onPreview}
            onAskAiFindRelated={(d) => {
              const existingPaths = (d.items ?? []).map((it) => it.filePath).slice(0, 5).join('、') || '暂无';
              onAskAi(
                `请帮我为已创建的项目抽屉「${d.name}」（ID: ${d.id}，当前关联路径：${existingPaths}）在电脑全盘范围内补充寻找可能散落在其他目录的相关文档、PPT、表格、截图或配套资料，并用 propose_drawer_action (action: "add_items", drawer_id: ${d.id}) 生成一键补充关联卡片。`
              );
            }}
            onNotify={onNotify}
          />
        </aside>
      )}

      <DrawerFormModal
        open={formOpen}
        categories={categories}
        initial={editingDrawer}
        onClose={() => setFormOpen(false)}
        onSaved={async (saved) => {
          await onRefreshAll();
          onSelectDrawer(saved.id);
          onNotify(editingDrawer ? `已更新「${saved.name}」` : `已新建工作抽屉「${saved.name}」`);
        }}
      />
    </div>
  );
};
