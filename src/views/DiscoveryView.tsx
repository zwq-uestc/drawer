import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Compass,
  FolderOpen,
  FolderPlus,
  Loader2,
  MinusCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AIModelConfig,
  DiscoverySuggestion,
  IndexedFile,
  NoDrawerMark,
  ScanProgressEvent,
  WatchedRoot,
  WorkDrawer,
} from '@shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FileTypeIcon, formatBytes } from '../components/FilePreviewModal';
import { FullDiskScanPanel } from '../components/FullDiskScanPanel';

interface Props {
  drawers: WorkDrawer[];
  unarchivedCount: number;
  activeModel: AIModelConfig | null;
  scanProgress: ScanProgressEvent | null;
  onRefreshAll: () => Promise<void>;
  onStartAiInventory: (rescanDrives?: string[]) => void;
  onAskAi: (prompt: string) => void;
  onOpenDrawer: (id: number) => void;
  onGoSettings: () => void;
  onPreview: (filePath: string) => void;
  onNotify: (msg: string) => void;
}

export const DiscoveryView: React.FC<Props> = ({
  drawers,
  unarchivedCount,
  activeModel,
  scanProgress,
  onRefreshAll,
  onStartAiInventory,
  onAskAi,
  onOpenDrawer,
  onGoSettings,
  onPreview,
  onNotify,
}) => {
  const [roots, setRoots] = useState<WatchedRoot[]>([]);
  const [suggestions, setSuggestions] = useState<DiscoverySuggestion[]>([]);
  const [unarchived, setUnarchived] = useState<{ total: number; items: IndexedFile[] }>({ total: 0, items: [] });
  const [noDrawerMarks, setNoDrawerMarks] = useState<{ total: number; items: NoDrawerMark[] }>({
    total: 0,
    items: [],
  });
  const [noDrawerLimit, setNoDrawerLimit] = useState(100);
  const [unarchivedQuery, setUnarchivedQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discoverMode, setDiscoverMode] = useState<'heuristic' | 'ai'>('heuristic');
  const [targetDrawerMap, setTargetDrawerMap] = useState<Record<number, number>>({});
  const [pendingRemoveRoot, setPendingRemoveRoot] = useState<WatchedRoot | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(unarchivedQuery), 220);
    return () => clearTimeout(t);
  }, [unarchivedQuery]);

  const loadData = async (q = debouncedQuery) => {
    const [r, u, n] = await Promise.all([
      window.drawerApi.listRoots(),
      window.drawerApi.listUnarchivedFiles(80, 0, q),
      window.drawerApi.listNoDrawerMarks(noDrawerLimit, 0, ''),
    ]);
    setRoots(r);
    setUnarchived(u);
    setNoDrawerMarks(n);
  };

  useEffect(() => {
    void loadData(debouncedQuery);
  }, [debouncedQuery, unarchivedCount, noDrawerLimit]);

  const handleAddRoot = async () => {
    const added = await window.drawerApi.addRoot();
    if (!added) return;
    onNotify(`已添加授权目录：${added.path}，开始建立只读索引…`);
    await loadData();
    await handleScan(added.id);
  };

  const handleScan = async (rootId?: number) => {
    setScanning(true);
    try {
      const res = await window.drawerApi.scanRoot(rootId);
      await loadData();
      await onRefreshAll();
      onNotify(`扫描完成：检查 ${res.scanned} 个文件，更新 ${res.indexed} 项索引`);
    } finally {
      setScanning(false);
    }
  };

  const handleRemoveRoot = async (rootId: number) => {
    await window.drawerApi.removeRoot(rootId);
    await loadData();
    await onRefreshAll();
    onNotify('已移除授权目录及其索引（原目录文件未受任何影响）');
  };

  const handleToggleRoot = async (rootId: number, enabled: boolean) => {
    await window.drawerApi.toggleRoot(rootId, enabled);
    await loadData();
  };

  const handleDiscover = async (useAi: boolean) => {
    setDiscoverMode(useAi ? 'ai' : 'heuristic');
    setDiscovering(true);
    try {
      const list = await window.drawerApi.discoverWork(useAi);
      setSuggestions(list);
      if (list.length === 0) {
        onNotify('未发现新的待归档工作簇（可能所有文件已归档或尚未扫描目录）');
      } else {
        onNotify(`发现 ${list.length} 组可归档的历史工作建议`);
      }
    } finally {
      setDiscovering(false);
    }
  };

  const handleAcceptSuggestion = async (s: DiscoverySuggestion) => {
    const created = await window.drawerApi.acceptDiscoverySuggestion(s);
    setSuggestions((prev) => prev.filter((x) => x.id !== s.id));
    await loadData();
    await onRefreshAll();
    onNotify(`已建立虚拟抽屉「${created.name}」`);
  };

  const handleAssignFile = async (file: IndexedFile) => {
    const drawerId = targetDrawerMap[file.id] || drawers[0]?.id;
    if (!drawerId) {
      onNotify('请先创建一个工作抽屉');
      return;
    }
    await window.drawerApi.addItemsToDrawer(drawerId, [
      { filePath: file.path, displayName: file.name, itemType: 'file' },
    ]);
    await loadData();
    await onRefreshAll();
    const targetName = drawers.find((d) => d.id === drawerId)?.name ?? '';
    onNotify(`已将「${file.name}」关联到「${targetName}」`);
  };

  const handleMarkNone = async (file: IndexedFile) => {
    await window.drawerApi.markNoDrawer(
      [{ filePath: file.path, itemType: 'file' }],
      '手动归入 none（不放入抽屉）'
    );
    await loadData();
    await onRefreshAll();
    onNotify(`已将「${file.name}」归入 none，不再出现在未归档中（可在下方恢复）`);
  };

  const handleRestoreNone = async (mark: NoDrawerMark) => {
    await window.drawerApi.unmarkNoDrawer(mark.path);
    await loadData();
    await onRefreshAll();
    onNotify(`已恢复「${mark.path}」到未归档`);
  };

  return (
    <div className="stage">
      <div className="stage-scroll">
        <div className="stage-inner">
          {/* ---------------- page head ---------------- */}
          <header className="page-head">
            <div>
              <div className="page-eyebrow">Discovery & indexing</div>
              <h1 className="page-title">全盘发现</h1>
              <p className="page-sub">
                默认只读扫描授权目录，自动排除系统文件夹与密钥文件，支持实时变更监听与跨目录工作聚类。
              </p>
            </div>
            <div className="flex flex-none items-center gap-2">
              <button type="button" onClick={handleAddRoot} className="btn btn-primary">
                <FolderPlus /> 添加授权目录
              </button>
              <button
                type="button"
                onClick={() => handleScan()}
                disabled={scanning || roots.length === 0}
                className="btn btn-secondary"
              >
                <RefreshCw className={scanning ? 'animate-spin' : ''} />
                {scanning ? '正在扫描…' : '全量重新扫描'}
              </button>
            </div>
          </header>

          <div className="mt-6 space-y-5">
            {/* ---------------- full-disk scanner ---------------- */}
            <FullDiskScanPanel
              compact
              activeModel={activeModel}
              scanProgress={scanProgress}
              onRefreshAll={async () => {
                await loadData();
                await onRefreshAll();
              }}
              onStartAiInventoryInAssistant={onStartAiInventory}
              onGoSettings={onGoSettings}
              onPreview={onPreview}
              onNotify={onNotify}
            />

            {/* ---------------- live root scan progress ---------------- */}
            {scanProgress &&
              scanProgress.mode !== 'full_disk' &&
              scanProgress.status !== 'done' &&
              scanProgress.status !== 'cancelled' && (
                <div className="card flex items-start gap-3 px-4 py-3.5 text-[12px]">
                  <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-warn" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-ink-1">
                      正在建立本地 SQLite FTS5 + 语义向量索引（已扫描 {scanProgress.scannedFiles}，已更新{' '}
                      {scanProgress.indexedFiles}）
                    </div>
                    {scanProgress.currentFile && (
                      <div className="mt-0.5 truncate font-mono text-[11px] text-ink-4">
                        {scanProgress.currentFile}
                      </div>
                    )}
                    <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-surface-3">
                      <div className="h-full w-full origin-left rounded-full bg-warn animate-breathe" />
                    </div>
                  </div>
                </div>
              )}

            {/* ---------------- authorized roots ---------------- */}
            <section className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
                    已授权监控目录
                  </h2>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    开启后自动通过文件监听同步新增与修改
                  </p>
                </div>
                <span className="badge badge-neutral num flex-none">{roots.length}</span>
              </div>

              {roots.length === 0 ? (
                <div className="empty mt-4">
                  <strong>尚未添加电脑目录</strong>
                  <span>点击右上角「添加授权目录」选择桌面、文档、D 盘项目目录等。</span>
                </div>
              ) : (
                <div className="mt-4 space-y-2">
                  {roots.map((r) => (
                    <div
                      key={r.id}
                      className="row card-quiet flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <label
                          className="flex flex-none cursor-pointer items-center rounded-full focus-within:ring-2 focus-within:ring-accent/40"
                          title="启用/暂停监控"
                        >
                          <input
                            type="checkbox"
                            checked={r.enabled}
                            onChange={(e) => handleToggleRoot(r.id, e.target.checked)}
                            className="sr-only"
                            aria-label={`启用或暂停监控 ${r.label}`}
                          />
                          <span
                            className={`switch ${r.enabled ? 'is-on' : ''}`}
                            aria-hidden="true"
                          />
                        </label>
                        <div className="min-w-0">
                          <div className="row-title truncate text-[13.5px] font-semibold text-ink-2">
                            {r.label}
                          </div>
                          <div className="truncate font-mono text-[11px] text-ink-4">{r.path}</div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-[12px]">
                        <span className="num text-ink-3">{r.fileCount} 个文件</span>
                        <span className="hidden text-ink-4 sm:inline">
                          {r.lastScannedAt
                            ? `上次扫描 ${new Date(r.lastScannedAt).toLocaleTimeString('zh-CN')}`
                            : '待扫描'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleScan(r.id)}
                          disabled={scanning}
                          className="btn btn-xs btn-secondary"
                        >
                          扫描
                        </button>
                        <button
                          type="button"
                          onClick={() => window.drawerApi.showInFolder(r.path)}
                          className="btn btn-icon btn-xs btn-ghost"
                          title="打开目录"
                          aria-label="打开目录"
                        >
                          <FolderOpen />
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingRemoveRoot(r)}
                          className="btn btn-icon btn-xs btn-ghost hover:text-danger"
                          title="移除目录"
                          aria-label="移除目录"
                        >
                          <Trash2 />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ---------------- work discovery engine ---------------- */}
            <section className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
                    自动工作发现与跨目录聚类
                  </h2>
                  <p className="mt-1 max-w-[60ch] text-[12px] leading-relaxed text-ink-3">
                    识别代码工程目录与分散在不同位置的同类办公文件，生成「虚拟抽屉」归档建议（审阅后一键收入，不改动原文件）。
                  </p>
                </div>
                <div className="flex flex-none items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDiscover(false)}
                    disabled={discovering}
                    className="btn btn-sm btn-secondary"
                  >
                    <Compass className="text-warn" />
                    {discovering && discoverMode === 'heuristic' ? '分析中…' : '本地快速发现'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDiscover(true)}
                    disabled={discovering}
                    className="btn btn-sm btn-primary"
                  >
                    <Sparkles />
                    {discovering && discoverMode === 'ai' ? 'AI 深度聚类中…' : 'AI 智能聚类发现'}
                  </button>
                </div>
              </div>

              {suggestions.length > 0 ? (
                <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {suggestions.map((s) => (
                    <article key={s.id} className="card card-lift flex flex-col gap-2.5 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-ink-1">{s.name}</span>
                            <span className="badge badge-neutral">{s.category}</span>
                            <span
                              className={`badge num ${
                                s.source === 'ai' ? 'badge-accent' : 'badge-positive'
                              }`}
                            >
                              {s.source === 'ai' ? 'AI 聚类' : '本地发现'} ·{' '}
                              {Math.round(s.confidence * 100)}%
                            </span>
                          </div>
                          <p className="mt-1 text-[12px] leading-relaxed text-ink-3">{s.reason}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAcceptSuggestion(s)}
                          className="btn btn-sm btn-primary shrink-0"
                        >
                          <CheckCircle2 /> 收入抽屉
                        </button>
                      </div>

                      {s.description && (
                        <p className="text-[12px] leading-relaxed text-ink-2">{s.description}</p>
                      )}

                      <div className="hairline-t space-y-1 pt-2.5">
                        {s.items.slice(0, 6).map((it) => (
                          <div key={it.filePath} className="flex items-center gap-2 text-[12px]">
                            <span className="badge badge-neutral flex-none">{it.role}</span>
                            <button
                              type="button"
                              onClick={() => onPreview(it.filePath)}
                              className="truncate font-medium text-ink-2 transition-colors duration-200 hover:text-accent"
                            >
                              {it.displayName}
                            </button>
                            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-4">
                              {it.filePath}
                            </span>
                          </div>
                        ))}
                        {s.items.length > 6 && (
                          <div className="text-[11px] text-ink-4">
                            还有 {s.items.length - 6} 个关联文件…
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="empty mt-4">
                  <strong>还没有聚类建议</strong>
                  <span>点击上方「本地快速发现」或「AI 智能聚类发现」，立即分析未归档的历史工作。</span>
                </div>
              )}
            </section>

            {/* ---------------- unarchived files triage ---------------- */}
            <section className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
                    未归档工作文件
                  </h2>
                  <p className="num mt-0.5 text-[12px] text-ink-3">
                    共 {unarchived.total} 项 · 当前显示 {unarchived.items.length} 项
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onAskAi(
                        '帮我把尚未归档的文件快速分类归档到合适的抽屉：先用 list_unarchived_files 查看分组，复用或新建抽屉，直接用 archive_files 批量执行，不要只给建议。'
                      )
                    }
                    className="btn btn-sm btn-primary shrink-0"
                    title="让 AI 读取未归档索引并直接批量归档（不会移动原文件）"
                  >
                    <Sparkles /> AI 批量归档
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onAskAi(
                        '把尚未归档的工作文件直接归入 none（不放入任何抽屉）：先用 list_unarchived_files 查看分组，然后用 archive_files 并设置 to_none=true 分批执行，不要新建抽屉，不要只给建议。'
                      )
                    }
                    className="btn btn-sm btn-secondary shrink-0"
                    title="让 AI 把未归档文件归入 none（不放入抽屉，可在下方恢复）"
                  >
                    <MinusCircle /> AI 归入 none
                  </button>
                  <div className="relative w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                    <input
                      value={unarchivedQuery}
                      onChange={(e) => setUnarchivedQuery(e.target.value)}
                      placeholder="筛选未归档文件名或路径…"
                      aria-label="筛选未归档文件"
                      className="field h-[34px] pl-8 text-[12px]"
                    />
                  </div>
                </div>
              </div>

              {unarchived.items.length === 0 ? (
                <div className="empty mt-4">
                  <strong>当前没有未归档文件</strong>
                  <span>已索引的文件都已归入抽屉或 none；新增文件会在下次扫描后出现在这里。</span>
                </div>
              ) : (
                <div className="mt-3 max-h-[380px] divide-y divide-line-soft overflow-y-auto">
                  {unarchived.items.map((f) => (
                    <div key={f.id} className="row flex items-center gap-3 py-2.5 text-[12px]">
                      <FileTypeIcon type={f.fileType} className="h-4 w-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => onPreview(f.path)}
                          className="row-title block truncate text-left font-medium text-ink-2"
                        >
                          {f.name}
                        </button>
                        <div className="truncate font-mono text-[11px] text-ink-4">{f.path}</div>
                      </div>
                      <span className="num hidden shrink-0 text-[11px] text-ink-4 md:inline">
                        {formatBytes(f.size)} · {new Date(f.mtime).toLocaleDateString('zh-CN')}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {drawers.length > 0 && (
                          <>
                            <select
                              value={targetDrawerMap[f.id] ?? drawers[0].id}
                              onChange={(e) =>
                                setTargetDrawerMap((m) => ({ ...m, [f.id]: Number(e.target.value) }))
                              }
                              aria-label="选择目标抽屉"
                              className="field h-[28px] w-auto max-w-[130px] px-2 text-[11.5px]"
                            >
                              {drawers.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => handleAssignFile(f)}
                              className="btn btn-xs btn-secondary"
                              title="关联到选中抽屉"
                            >
                              <Plus /> 归档
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => handleMarkNone(f)}
                          className="btn btn-xs btn-ghost"
                          title="不放入任何抽屉，仅从“未归档”中隐藏（可恢复）"
                        >
                          <MinusCircle /> 无抽屉
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* ---------------- none marks ---------------- */}
            {noDrawerMarks.total > 0 && (
              <details className="card p-5">
                <summary className="cursor-pointer text-[12.5px] font-semibold text-ink-2">
                  已归入 none（不放入抽屉）{noDrawerMarks.total} 项 · 展开查看 / 恢复
                </summary>
                <p className="mt-2 text-[11.5px] leading-relaxed text-ink-4">
                  这些路径已从“未归档”中隐藏，但没有进入任何抽屉，也没有移动或删除原文件。
                </p>
                <div className="mt-3 max-h-[260px] divide-y divide-line-soft overflow-y-auto">
                  {noDrawerMarks.items.map((mark) => (
                    <div key={mark.id} className="row flex items-center gap-2 py-2 text-[12px]">
                      <span className="badge badge-neutral flex-none">
                        {mark.itemType === 'folder' ? '文件夹' : '文件'}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-[11px] text-ink-2" title={mark.path}>
                          {mark.path}
                        </div>
                        {mark.note && (
                          <div className="truncate text-[10.5px] text-ink-4">{mark.note}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRestoreNone(mark)}
                        className="btn btn-xs btn-secondary shrink-0"
                      >
                        <RotateCcw /> 恢复
                      </button>
                    </div>
                  ))}
                </div>
                {noDrawerMarks.total > noDrawerMarks.items.length && (
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div className="num text-[11.5px] text-ink-4">
                      已显示最近 {noDrawerMarks.items.length} / {noDrawerMarks.total}{' '}
                      项；恢复后会重新出现在未归档列表中。
                    </div>
                    <button
                      type="button"
                      onClick={() => setNoDrawerLimit((n) => n + 200)}
                      className="btn btn-xs btn-secondary shrink-0"
                    >
                      显示更多
                    </button>
                  </div>
                )}
              </details>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingRemoveRoot)}
        title="确认移除授权监控目录？"
        description="移除后将停止监听该目录并清除其本地索引缓存（不会删除或改动硬盘上的原始文件）。"
        detail={pendingRemoveRoot?.path}
        confirmLabel="确认移除"
        danger
        onCancel={() => setPendingRemoveRoot(null)}
        onConfirm={() => {
          const id = pendingRemoveRoot?.id;
          setPendingRemoveRoot(null);
          if (id != null) void handleRemoveRoot(id);
        }}
      />
    </div>
  );
};
