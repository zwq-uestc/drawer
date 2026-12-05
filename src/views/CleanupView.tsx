import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Folder,
  Home,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { JunkAgentGroup, JunkInventory, JunkItem } from '@shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatBytes } from '../components/FilePreviewModal';

interface Props {
  onNotify: (msg: string) => void;
  onAskAi: (prompt: string) => void;
}

const KIND_LABELS: Record<JunkItem['kind'], string> = {
  cache: '缓存',
  log: '日志',
  temp: '临时',
  sandbox: '沙箱',
  build: '构建/依赖',
  empty: '空目录',
  work: '工作文件夹',
  data: '数据',
};

const KIND_STYLES: Record<JunkItem['kind'], string> = {
  cache: 'badge badge-info',
  log: 'badge badge-neutral',
  temp: 'badge badge-warn',
  sandbox: 'badge badge-accent',
  build: 'badge badge-warn',
  empty: 'badge badge-neutral',
  work: 'badge badge-danger',
  data: 'badge badge-positive',
};

function agentIcon(id: string): string {
  if (id === 'agent-workspaces') return 'W';
  if (id === 'user-home') return 'H';
  if (id.includes('claude')) return 'A';
  if (id.includes('codex')) return 'C';
  if (id.includes('antigravity')) return 'G';
  if (id.includes('trae')) return 'T';
  if (id.includes('qoder')) return 'Q';
  if (id.includes('cursor')) return '◉';
  return 'A';
}

export const CleanupView: React.FC<Props> = ({ onNotify, onAskAi }) => {
  const [inventory, setInventory] = useState<JunkInventory | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  const runScan = async (forceRefresh = false) => {
    setScanning(true);
    try {
      const inv = await window.drawerApi.scanJunkInventory(forceRefresh);
      setInventory(inv);
      setSelected(new Set());
      setExpanded(new Set(inv.groups.slice(0, 1).map((g) => g.agentId)));
      if (forceRefresh) {
        onNotify(
          `清点完成：${inv.groups.length} 组 Agent 数据，可清理垃圾 ${formatBytes(inv.junkBytes)}`
        );
      }
    } catch (err) {
      onNotify(`清点失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void runScan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allItems = useMemo(() => {
    const map = new Map<string, JunkItem>();
    for (const group of inventory?.groups ?? []) {
      for (const item of group.items) map.set(item.id, item);
    }
    return map;
  }, [inventory]);

  const selectedItems = useMemo(
    () => Array.from(selected).map((id) => allItems.get(id)).filter((x): x is JunkItem => Boolean(x)),
    [allItems, selected]
  );
  const selectedBytes = selectedItems.reduce((sum, item) => sum + item.sizeBytes, 0);

  const toggleItem = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleGroup = (group: JunkAgentGroup) => {
    setSelected((prev) => {
      const next = new Set(prev);
      // Never bulk-select work folders: they are real projects and must be
      // ticked one by one after looking at the path.
      const ids = group.items.filter((i) => i.kind !== 'data' && i.kind !== 'work').map((i) => i.id);
      const allSelected = ids.length > 0 && ids.every((id) => next.has(id));
      for (const id of ids) {
        if (allSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const selectSafeForGroup = (group: JunkAgentGroup) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of group.items) {
        if (item.kind !== 'data' && item.safe) next.add(item.id);
      }
      return next;
    });
  };

  const handleClean = async () => {
    setConfirmOpen(false);
    if (selectedItems.length === 0) return;
    setCleaning(true);
    try {
      const res = await window.drawerApi.cleanJunkItems(selectedItems.map((i) => i.path));
      if (res.errors.length > 0) {
        onNotify(
          `已清理 ${res.cleaned} 项（${formatBytes(res.freedBytes)}），${res.errors.length} 项失败：${res.errors[0]}`
        );
      } else {
        onNotify(`已清理 ${res.cleaned} 项，释放 ${formatBytes(res.freedBytes)}（已移入回收站）`);
      }
      await runScan(true);
    } finally {
      setCleaning(false);
    }
  };

  const handleAskAi = () => {
    if (!inventory) return;
    const digest = inventory.groups
      .slice(0, 20)
      .map(
        (g) =>
          `- ${g.agentName}: 总 ${formatBytes(g.totalBytes)}，垃圾 ${formatBytes(
            g.items.filter((i) => i.kind !== 'work').reduce((s, i) => s + i.sizeBytes, 0)
          )}，${g.items.length} 项`
      )
      .join('\n');
    onAskAi(
      `请根据 Drawer 刚完成的 Agent 垃圾清点结果，按 Agent 分别给出保守的清理方案，并用 todo_write 列出步骤。只清理缓存/日志/临时/沙箱文件，保留对话记录和配置，不要删除工作文件夹。清点摘要：\n${digest}`
    );
  };

  const totalAgents = inventory?.groups.filter((g) => g.agentId !== 'user-home' && g.agentId !== 'agent-workspaces').length ?? 0;

  return (
    <div className="stage">
      <div className="stage-scroll">
        <div className="stage-inner">
          {/* ---------------- page head ---------------- */}
          <header className="page-head">
            <div>
              <div className="page-eyebrow">Storage & cleanup</div>
              <h1 className="page-title">磁盘清点</h1>
              <p className="page-sub">
                清点 {inventory?.rootPath ?? 'C:\\Users\\Administrator'} 下 Agent 软件产生的缓存、日志、临时文件、沙箱与工作目录。
              </p>
            </div>
            <div className="flex flex-none items-center gap-2">
              <button
                type="button"
                onClick={handleAskAi}
                disabled={!inventory}
                className="btn btn-secondary"
              >
                <Sparkles className="text-accent" /> 让 AI 分 Agent 整理
              </button>
              <button
                type="button"
                onClick={() => void runScan(true)}
                disabled={scanning}
                className="btn btn-primary"
              >
                <RefreshCw className={scanning ? 'animate-spin' : ''} />
                {scanning ? '正在清点…' : '重新清点'}
              </button>
            </div>
          </header>

          {/* ---------------- inventory stats ---------------- */}
          <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              { label: '识别 Agent', value: String(totalAgents), note: '含未安装但保留数据的记录' },
              {
                label: 'Agent 数据总量',
                value: inventory ? formatBytes(inventory.totalBytes) : '—',
                note: '包含配置、对话、缓存与工作文件',
              },
              {
                label: '可清理垃圾',
                value: inventory ? formatBytes(inventory.junkBytes) : '—',
                note: '缓存/日志/临时/沙箱/构建产物',
              },
              {
                label: '文件数',
                value: inventory ? inventory.fileCount.toLocaleString('zh-CN') : '—',
                note: inventory ? `清点时间 ${new Date(inventory.scannedAt).toLocaleTimeString('zh-CN')}` : '尚未清点',
              },
            ].map((card) => (
              <div key={card.label} className="card px-4 py-3.5">
                <div className="stat-label">{card.label}</div>
                <div className="stat-value mt-1">{card.value}</div>
                <div className="mt-1 text-[11px] text-ink-4">{card.note}</div>
              </div>
            ))}
          </div>

          {/* ---------------- safety promise ---------------- */}
          <div className="mt-4 flex items-start gap-2.5 rounded-card border border-positive/25 bg-positive-soft/50 px-4 py-3 text-[11.5px] leading-relaxed text-ink-2">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-positive" />
            <div>
              所有清理都通过 Windows 回收站执行，可恢复；不会删除 Agent 根配置目录（如 .claude/.codex/.gemini）和对话记录。
              工作文件夹与构建/依赖目录标记为「谨慎」，需要你明确勾选才会清理。
            </div>
          </div>

          {/* ---------------- grouped inventory ---------------- */}
          <div className="mt-5">
            {scanning && !inventory ? (
              <div className="card flex flex-col items-center gap-3 py-16 text-center text-[12px] text-ink-4">
                <Loader2 className="h-6 w-6 animate-spin text-accent" />
                正在分 Agent 清点缓存、日志与工作目录，目录较多时可能需要几十秒…
              </div>
            ) : !inventory || inventory.groups.length === 0 ? (
              <div className="empty">
                <strong>没有发现可清点的 Agent 数据目录</strong>
                <span>确认本机已安装的 Agent 之后，点击右上角「重新清点」再试一次。</span>
              </div>
            ) : (
              <div className="space-y-3">
                {inventory.groups.map((group) => {
                  const isOpen = expanded.has(group.agentId);
                  const garbage = group.items.filter((i) => i.kind !== 'work' && i.kind !== 'data');
                  const garbageBytes = garbage.reduce((sum, i) => sum + i.sizeBytes, 0);
                  const selectableItems = group.items.filter((i) => i.kind !== 'work');
                  const selectedInGroup = selectableItems.filter((i) => selected.has(i.id)).length;
                  return (
                    <section key={group.agentId} className="card overflow-hidden">
                      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
                        <button
                          type="button"
                          onClick={() =>
                            setExpanded((prev) => {
                              const next = new Set(prev);
                              if (next.has(group.agentId)) next.delete(group.agentId);
                              else next.add(group.agentId);
                              return next;
                            })
                          }
                          className="group flex min-w-0 flex-1 items-center gap-2 text-left"
                          aria-expanded={isOpen}
                        >
                          <span className="flex h-5 w-5 flex-none items-center justify-center rounded-full text-ink-4 transition-colors duration-200 group-hover:text-ink-2">
                            {isOpen ? (
                              <ChevronDown className="h-4 w-4" />
                            ) : (
                              <ChevronRight className="h-4 w-4" />
                            )}
                          </span>
                          <span className="flex h-8 w-8 flex-none items-center justify-center rounded-[12px] bg-surface-3 text-[12px] font-bold text-ink-2">
                            {group.agentId === 'agent-workspaces' ? (
                              <Folder className="h-4 w-4" />
                            ) : group.agentId === 'user-home' ? (
                              <Home className="h-4 w-4" />
                            ) : (
                              agentIcon(group.agentId)
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-[13.5px] font-semibold text-ink-1">
                              {group.agentName}
                            </span>
                            <span className="block truncate font-mono text-[10.5px] text-ink-4">
                              {group.rootPath}
                            </span>
                          </span>
                        </button>

                        <div className="flex shrink-0 items-center gap-3 text-[11.5px] text-ink-3">
                          <span>
                            总计{' '}
                            <b className="num font-semibold text-ink-1">
                              {formatBytes(group.totalBytes)}
                            </b>
                          </span>
                          <span>
                            可清理{' '}
                            <b className="num font-semibold text-warn">{formatBytes(garbageBytes)}</b>
                          </span>
                          <span className="num">{group.items.length} 项</span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => selectSafeForGroup(group)}
                            className="btn btn-xs btn-secondary"
                          >
                            选中安全垃圾
                          </button>
                          {selectableItems.length > 0 && (
                            <button
                              type="button"
                              onClick={() => toggleGroup(group)}
                              className="btn btn-xs btn-secondary"
                            >
                              {selectedInGroup === selectableItems.length ? '取消全选' : '全选'}
                            </button>
                          )}
                        </div>
                      </div>

                      {isOpen && (
                        <div className="hairline-t divide-y divide-line-soft">
                          {group.items.length === 0 ? (
                            <div className="px-4 py-6 text-center text-[12px] text-ink-4">
                              这个 Agent 没有发现可清理内容，仅有配置/对话数据。
                            </div>
                          ) : (
                            group.items.map((item) => (
                              <label
                                key={item.id}
                                className="row flex cursor-pointer items-start gap-3 px-4 py-2.5 hover:bg-surface-2/70"
                              >
                                <input
                                  type="checkbox"
                                  checked={selected.has(item.id)}
                                  onChange={() => toggleItem(item.id)}
                                  className="mt-1 shrink-0 accent-accent"
                                />
                                <span className={`mt-0.5 flex-none ${KIND_STYLES[item.kind]}`}>
                                  {KIND_LABELS[item.kind]}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="row-title truncate text-[12.5px] font-medium text-ink-2">
                                    {item.name}
                                  </div>
                                  <div className="truncate font-mono text-[10.5px] text-ink-4">
                                    {item.path}
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-ink-4">
                                    <span>{item.note}</span>
                                    {item.safe ? (
                                      <span className="badge badge-positive">
                                        <CheckCircle2 /> 安全
                                      </span>
                                    ) : (
                                      <span className="badge badge-warn">
                                        <AlertTriangle /> 谨慎
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="shrink-0 text-right">
                                  <div className="num text-[12px] font-semibold text-ink-1">
                                    {formatBytes(item.sizeBytes)}
                                  </div>
                                  <div className="num text-[10.5px] text-ink-4">
                                    {item.fileCount.toLocaleString('zh-CN')} 文件
                                  </div>
                                </div>
                              </label>
                            ))
                          )}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </div>

          {/* ---------------- floating selection bar ---------------- */}
          {selectedItems.length > 0 && (
            <div className="glass sticky bottom-3 z-20 mt-4 flex items-center justify-between gap-3 rounded-card px-4 py-3">
              <div className="text-[12px] text-ink-1">
                已选择 <b className="num font-semibold">{selectedItems.length}</b> 项，共{' '}
                <b className="num font-semibold">{formatBytes(selectedBytes)}</b>
                <div className="mt-0.5 text-[10.5px] text-ink-3">
                  删除后进入 Windows 回收站，可手动恢复
                </div>
              </div>
              <div className="flex flex-none items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="btn btn-sm btn-ghost"
                >
                  清空选择
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmOpen(true)}
                  disabled={cleaning}
                  className="btn btn-sm btn-danger"
                >
                  {cleaning ? <Loader2 className="animate-spin" /> : <Trash2 />}
                  清理选中
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title={`确认清理 ${selectedItems.length} 项？`}
        description={`共 ${formatBytes(selectedBytes)}，将移入 Windows 回收站。${
          selectedItems.some((i) => i.kind === 'work')
            ? '其中包含工作文件夹，删除会移除实际项目文件。'
            : '不会影响 Agent 的对话记录与配置。'
        }`}
        detail={selectedItems
          .slice(0, 5)
          .map((i) => i.path)
          .join('\n')}
        confirmLabel="移入回收站"
        danger
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleClean()}
      />
    </div>
  );
};
