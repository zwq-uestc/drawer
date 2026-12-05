import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Clock,
  FolderOpen,
  Link2,
  Loader2,
  MessagesSquare,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ExternalAgentSummary,
  ExternalChatScanProgress,
  ExternalConversation,
  ExternalConversationMessage,
  WorkDrawer,
} from '@shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { SimpleMarkdown } from '../components/SimpleMarkdown';

interface Props {
  drawers: WorkDrawer[];
  onRefreshAll: () => Promise<void>;
  onNotify: (msg: string) => void;
}

/* Per-agent identity colours (data-driven, same family as the drawer palette). */
const AGENT_MARKS: Record<string, string> = {
  'claude-code': '#C48420',
  codex: '#2F9381',
  antigravity: '#3874CB',
  'gemini-cli': '#6056DB',
  cline: '#8B5CF6',
  qoder: '#CF4C5B',
  workbuddy: '#3874CB',
  zcode: '#8B5CF6',
};
const AGENT_MARK_FALLBACK = '#6056DB';

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '暂无记录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

function projectLabel(p: string): string {
  if (!p) return '未记录工作目录';
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : p;
}

export const AgentView: React.FC<Props> = ({ drawers, onRefreshAll, onNotify }) => {
  const [agents, setAgents] = useState<ExternalAgentSummary[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('all');
  const [conversations, setConversations] = useState<ExternalConversation[]>([]);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(60);
  const [msgVisibleCount, setMsgVisibleCount] = useState(80);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ExternalChatScanProgress | null>(null);
  const [lastScan, setLastScan] = useState<string | null>(null);
  const [selected, setSelected] = useState<ExternalConversation | null>(null);
  const [messages, setMessages] = useState<ExternalConversationMessage[]>([]);
  const [messageLoading, setMessageLoading] = useState(false);
  const [deleteWorkFolder, setDeleteWorkFolder] = useState(false);
  const [manualWorkFolder, setManualWorkFolder] = useState('');
  const [pendingDelete, setPendingDelete] = useState<ExternalConversation | null>(null);
  const [attachDrawerId, setAttachDrawerId] = useState<number>(0);
  const selectedIdRef = useRef<number | null>(null);

  const loadAgents = useCallback(async () => {
    const list = await window.drawerApi.listExternalAgents();
    setAgents(list);
    setLastScan(list.find((a) => a.lastScanAt)?.lastScanAt ?? null);
  }, []);

  const loadConversations = useCallback(async (agentId: string, q: string) => {
    const list = await window.drawerApi.listExternalConversations({
      agentId: agentId === 'all' ? undefined : agentId,
      query: q.trim() || undefined,
      limit: 2000,
    });
    setConversations(list);
    return list;
  }, []);

  const refreshAllData = useCallback(
    async (agentId = selectedAgentId, q = query) => {
      await loadAgents();
      const list = await loadConversations(agentId, q);
      if (selectedIdRef.current != null) {
        const fresh = list.find((c) => c.id === selectedIdRef.current);
        if (fresh) setSelected(fresh);
      }
    },
    [loadAgents, loadConversations, query, selectedAgentId]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setLoading(true);
      try {
        const [agentList, list] = await Promise.all([
          window.drawerApi.listExternalAgents(),
          window.drawerApi.listExternalConversations({ limit: 2000 }),
        ]);
        if (cancelled) return;
        setAgents(agentList);
        setConversations(list);
        setLastScan(agentList.find((a) => a.lastScanAt)?.lastScanAt ?? null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsub = window.drawerApi.onExternalChatScan((ev) => {
      setScanProgress(ev);
      if (ev.status === 'done') {
        void refreshAllData();
        setScanning(false);
      }
    });
    return unsub;
  }, [refreshAllData]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 180);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (loading) return;
    setVisibleCount(60);
    void loadConversations(selectedAgentId, debouncedQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAgentId, debouncedQuery]);

  const visibleConversations = useMemo(
    () => conversations.slice(0, visibleCount),
    [conversations, visibleCount]
  );

  const codexCounts = useMemo(() => {
    if (selectedAgentId !== 'codex') return null;
    let indexOnly = 0;
    for (const c of conversations) {
      if (c.sourceFormat === 'codex-thread-sqlite') indexOnly++;
    }
    return { readable: conversations.length - indexOnly, indexOnly };
  }, [selectedAgentId, conversations]);

  const totalConversations = useMemo(
    () => agents.reduce((sum, a) => sum + a.conversationCount, 0),
    [agents]
  );

  const handleScan = async () => {
    setScanning(true);
    try {
      const res = await window.drawerApi.scanExternalConversations();
      await refreshAllData();
      setLastScan(res.scannedAt);
      onNotify(
        res.added > 0
          ? `扫描完成：新增 ${res.added} 个对话（共 ${res.total} 个）`
          : `扫描完成：没有发现新的对话（共 ${res.total} 个）`
      );
    } catch (err) {
      onNotify(`扫描失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setScanning(false);
    }
  };

  const handleOpenConversation = async (conv: ExternalConversation) => {
    setSelected(conv);
    selectedIdRef.current = conv.id;
    setMsgVisibleCount(80);
    setAttachDrawerId(0);
    setDeleteWorkFolder(false);
    setManualWorkFolder('');
    setMessageLoading(true);
    try {
      const res = await window.drawerApi.getExternalConversationMessages(conv.id);
      if (res.conversation) setSelected(res.conversation);
      setMessages(res.messages);
    } finally {
      setMessageLoading(false);
    }
  };

  const handleAttach = async (drawerId: number) => {
    if (!selected || !drawerId) return;
    await window.drawerApi.attachConversationToDrawer(selected.id, drawerId);
    await refreshAllData();
    await onRefreshAll();
    const drawer = drawers.find((d) => d.id === drawerId);
    onNotify(`已把「${selected.title}」归入抽屉「${drawer?.name ?? drawerId}」`);
    setAttachDrawerId(0);
  };

  const handleDetach = async (drawerId: number) => {
    if (!selected) return;
    await window.drawerApi.detachConversationFromDrawer(selected.id, drawerId);
    await refreshAllData();
    await onRefreshAll();
    onNotify('已从抽屉移除该对话（对话记录本身保留）');
  };

  const handleDelete = async () => {
    const target = pendingDelete;
    if (!target) return;
    setPendingDelete(null);
    const res = await window.drawerApi.deleteExternalConversation(target.id, {
      deleteWorkFolder,
      workFolder: manualWorkFolder || undefined,
    });
    onNotify(res.message);
    if (res.ok) {
      if (selectedIdRef.current === target.id) {
        setSelected(null);
        selectedIdRef.current = null;
        setMessages([]);
      }
      await refreshAllData();
      await onRefreshAll();
    }
  };

  const handlePreviewFolder = async (p: string) => {
    const res = await window.drawerApi.showInFolder(p);
    if (!res.ok) onNotify(res.error || '打开目录失败');
  };

  const handlePickWorkFolder = async () => {
    const paths = await window.drawerApi.pickPathsForDrawer('folder');
    if (paths[0]) {
      setManualWorkFolder(paths[0]);
      setDeleteWorkFolder(true);
    }
  };

  return (
    <div className="stage">
      <div className="flex h-full gap-3 p-3">
        {/* ---------------- Conversation list (agent filter folded in) ---------------- */}
        <section className="card flex w-[360px] shrink-0 flex-col overflow-hidden">
          <div className="hairline-b px-3.5 py-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="page-eyebrow">External agents</div>
                <div className="mt-0.5 flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
                  <Bot className="h-4 w-4 flex-none text-accent" /> Agent 对话
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleScan()}
                disabled={scanning}
                className="btn btn-xs btn-secondary flex-none"
                title="立即扫描本机所有 Agent 的对话记录"
              >
                <RefreshCw className={scanning ? 'animate-spin' : ''} />
                {scanning ? '扫描中…' : '扫描'}
              </button>
            </div>

            {/* agent filter chips */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedAgentId('all');
                  setSelected(null);
                  selectedIdRef.current = null;
                }}
                className={`chip flex-none ${selectedAgentId === 'all' ? 'is-active' : ''}`}
              >
                <MessagesSquare /> 全部
                <span className="num text-ink-4">{totalConversations}</span>
              </button>
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => {
                    setSelectedAgentId(agent.id);
                    setSelected(null);
                    selectedIdRef.current = null;
                  }}
                  className={`chip flex-none ${selectedAgentId === agent.id ? 'is-active' : ''}`}
                  title={
                    agent.available
                      ? `${agent.name} · ${agent.conversationCount} 个对话`
                      : `${agent.name} · 未安装`
                  }
                >
                  <span
                    className="h-2 w-2 flex-none rounded-full"
                    style={{ background: AGENT_MARKS[agent.id] ?? AGENT_MARK_FALLBACK }}
                  />
                  {agent.name}
                  <span className="num text-ink-4">{agent.conversationCount}</span>
                </button>
              ))}
            </div>

            <div className="relative mt-2.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="按名字/路径搜索…"
                aria-label="搜索 Agent 对话"
                className="field h-[34px] pl-8 text-[12px]"
              />
            </div>

            {codexCounts && (
              <div className="num mt-2 text-[11px] text-ink-4">
                可读正文 {codexCounts.readable}
                {' · '}
                仅索引 {codexCounts.indexOnly}
              </div>
            )}
            {scanProgress && (
              <div className="mt-2 text-[11px] leading-relaxed text-ink-4">
                {scanProgress.message}
              </div>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {loading ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center text-[12px] text-ink-4">
                <Loader2 className="h-4 w-4 animate-spin" /> 正在读取本机 Agent 记录…
              </div>
            ) : conversations.length === 0 ? (
              <div className="px-3 py-10 text-center text-[12px] leading-relaxed text-ink-4">
                还没有发现对话记录。
                <br />
                点击右上角「扫描」，或在设置中确认已安装的 Agent。
              </div>
            ) : (
              <>
                {visibleConversations.map((c) => {
                  const active = selected?.id === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => void handleOpenConversation(c)}
                      className={`block w-full rounded-ctl border px-3 py-2.5 text-left transition-colors duration-200 ${
                        active
                          ? 'border-accent/35 bg-accent-soft/60'
                          : 'border-transparent hover:bg-surface-2'
                      }`}
                    >
                      <span className="flex items-start gap-1.5">
                        <span
                          className={`line-clamp-2 min-w-0 text-[12.5px] font-semibold leading-snug ${
                            active ? 'text-ink-1' : 'text-ink-2'
                          }`}
                        >
                          {c.title}
                        </span>
                        {(c.sourceFormat === 'codex-thread-sqlite' ||
                          c.sourceFormat === 'workbuddy-sqlite') && (
                          <span className="badge badge-neutral mt-0.5 flex-none">仅索引</span>
                        )}
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-ink-4">
                        <span className="truncate">
                          {c.agentName} · {projectLabel(c.projectPath)}
                        </span>
                        <span className="num shrink-0">{formatTime(c.updatedAt)}</span>
                      </span>
                      {c.attachedDrawerNames.length > 0 && (
                        <span className="mt-1.5 flex flex-wrap items-center gap-1">
                          {c.attachedDrawerNames.slice(0, 3).map((name) => (
                            <span key={name} className="badge badge-positive">
                              {name}
                            </span>
                          ))}
                        </span>
                      )}
                    </button>
                  );
                })}
                {conversations.length > visibleCount && (
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + 60)}
                    className="btn btn-sm btn-ghost mt-1 w-full border border-dashed border-line"
                  >
                    加载更多对话（还有 {conversations.length - visibleCount} 条）
                  </button>
                )}
              </>
            )}
          </div>

          <div className="hairline-t px-3.5 py-2 text-[11px] text-ink-4">
            最近扫描：{formatTime(lastScan)}
          </div>
        </section>

        {/* ---------------- Conversation reader ---------------- */}
        <main className="card flex min-w-0 flex-1 flex-col overflow-hidden">
          {!selected ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-panel border border-line-soft bg-surface-2 text-accent shadow-e1">
                <MessagesSquare className="h-6 w-6" />
              </span>
              <div className="text-[14px] font-semibold text-ink-1">选择一个对话查看内容</div>
              <p className="max-w-sm text-[12px] leading-relaxed text-ink-3">
                左侧按 Agent 分组列出本机 Claude Code、Codex、Antigravity、Gemini CLI、Cline
                等工具的聊天记录。只有点进名字才加载具体对话内容，不会一次性读取全部文件。
              </p>
            </div>
          ) : (
            <>
              <header className="hairline-b px-6 py-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[19px] font-semibold leading-snug tracking-[-0.015em] text-ink-1">
                        {selected.title}
                      </h2>
                      <span className="badge badge-accent">{selected.agentName}</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-ink-3">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" /> {formatTime(selected.updatedAt)}
                      </span>
                      <span className="num">{selected.messageCount} 条消息</span>
                      <span className="max-w-[420px] truncate font-mono text-[11px] text-ink-4">
                        {selected.projectPath || selected.sourcePath}
                      </span>
                      {manualWorkFolder && (
                        <span className="w-full truncate font-mono text-[10.5px] text-danger">
                          将一起清理：{manualWorkFolder}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    {selected.projectPath && (
                      <button
                        type="button"
                        onClick={() => void handlePreviewFolder(selected.projectPath)}
                        className="btn btn-xs btn-secondary"
                        title="在资源管理器中打开工作文件夹"
                      >
                        <FolderOpen /> 工作目录
                      </button>
                    )}
                    {(selected.projectPath || manualWorkFolder) && (
                      <label
                        className="inline-flex max-w-[280px] cursor-pointer select-none items-center gap-1.5 rounded-ctl border border-danger/30 bg-danger-soft/50 px-2.5 py-1.5 text-[11px] text-danger"
                        title={manualWorkFolder || selected.projectPath}
                      >
                        <input
                          type="checkbox"
                          checked={deleteWorkFolder}
                          onChange={(e) => setDeleteWorkFolder(e.target.checked)}
                          className="accent-danger"
                        />
                        连同工作文件夹
                      </label>
                    )}
                    <button
                      type="button"
                      onClick={() => void handlePickWorkFolder()}
                      className="btn btn-xs btn-secondary"
                      title="手动选择或更换要一起清理的工作文件夹（自动识别可能不准确）"
                    >
                      <FolderOpen />
                      {manualWorkFolder || selected.projectPath ? '更换文件夹' : '选择工作文件夹'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(selected)}
                      className="btn btn-xs btn-danger"
                    >
                      <Trash2 /> 清理
                    </button>
                  </div>
                </div>

                {/* Drawer links + attach control */}
                <div className="mt-3.5 flex flex-wrap items-center gap-2">
                  <Link2 className="h-3.5 w-3.5 flex-none text-ink-4" />
                  {selected.attachedDrawerNames.length === 0 ? (
                    <span className="text-[11.5px] text-ink-4">尚未归入抽屉</span>
                  ) : (
                    selected.attachedDrawerNames.map((name, idx) => {
                      const drawerId = selected.attachedDrawerIds[idx];
                      return (
                        <span
                          key={`${name}-${idx}`}
                          className="badge badge-positive h-[22px] pr-1"
                        >
                          {name}
                          <button
                            type="button"
                            onClick={() => void handleDetach(drawerId)}
                            className="flex h-4 w-4 items-center justify-center rounded-full transition-colors duration-200 hover:bg-danger-soft hover:text-danger"
                            title="从抽屉移除"
                            aria-label={`从抽屉移除 ${name}`}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      );
                    })
                  )}
                  <select
                    value={attachDrawerId || ''}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      setAttachDrawerId(id);
                      if (id) void handleAttach(id);
                    }}
                    aria-label="归入抽屉"
                    className="field ml-auto h-[30px] w-auto px-2 text-[11.5px]"
                  >
                    <option value="">归入抽屉…</option>
                    {drawers
                      .filter((d) => d.status !== 'archived')
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </select>
                </div>
              </header>

              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                {messageLoading ? (
                  <div className="flex flex-col items-center gap-2 py-16 text-[12px] text-ink-4">
                    <Loader2 className="h-4 w-4 animate-spin" /> 正在解析对话内容…
                  </div>
                ) : messages.length === 0 ? (
                  <div className="mx-auto max-w-[560px] py-16 text-center text-[12px] leading-relaxed text-ink-4">
                    {selected.sourceFormat === 'workbuddy-sqlite'
                      ? 'WorkBuddy 本机只保存会话索引，正文保存在云端，暂不可读取。仍可把它归入抽屉，或连同工作文件夹一起清理。'
                      : selected.sourceFormat === 'codex-thread-sqlite'
                      ? 'Codex 本机只保留了这个线程的名字和工作目录，对应的 rollout 正文已不在本机（可能是云端/远程会话）。仍可归入抽屉；清理时只会从 Drawer 隐藏，不会删除 Codex 云端记录。'
                      : '这个记录里没有可解析的文本消息，可能只有工具调用或附件。'}
                  </div>
                ) : (
                  <div className="mx-auto max-w-[760px] space-y-3">
                    {messages.length > msgVisibleCount && (
                      <button
                        type="button"
                        onClick={() => setMsgVisibleCount((prev) => prev + 80)}
                        className="btn btn-sm btn-ghost w-full border border-dashed border-line"
                      >
                        显示更早的 {messages.length - msgVisibleCount} 条消息（共 {messages.length} 条）
                      </button>
                    )}
                    {messages.slice(-msgVisibleCount).map((m, idx) => (
                      <article
                        key={`${m.role}-${messages.length - Math.min(messages.length, msgVisibleCount) + idx}`}
                        className={`rounded-card border p-4 ${
                          m.role === 'user'
                            ? 'border-line-soft bg-surface-2/60'
                            : 'border-accent/20 bg-accent-soft/35'
                        }`}
                      >
                        <div className="mb-2 flex items-center gap-2">
                          <span
                            className={`badge ${
                              m.role === 'user' ? 'badge-neutral' : 'badge-accent'
                            }`}
                          >
                            {m.role === 'user' ? '用户' : m.role === 'assistant' ? 'AI' : m.role}
                          </span>
                          {m.timestamp && (
                            <span className="num text-[10.5px] text-ink-4">
                              {new Date(m.timestamp).toLocaleString('zh-CN')}
                            </span>
                          )}
                        </div>
                        <div className="md whitespace-pre-wrap break-words">
                          <SimpleMarkdown content={m.text} />
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="清理这个 Agent 对话记录？"
        description={
          pendingDelete
            ? pendingDelete.sourceFormat === 'codex-thread-sqlite'
              ? `将从 Drawer 隐藏「${pendingDelete.title}」这条 Codex 索引记录，并清除它与抽屉的关联；不会删除 Codex 云端线程。${
                  deleteWorkFolder ? '对应的工作文件夹仍会移入回收站（可在回收站恢复）。' : ''
                }`
              : pendingDelete.sourceFormat === 'workbuddy-sqlite'
              ? `将从 WorkBuddy 本地数据库删除「${pendingDelete.title}」的索引记录，并清除它与抽屉的关联；云端正文不会被删除。${
                  deleteWorkFolder ? '对应的工作文件夹会移入回收站（可在回收站恢复）。' : ''
                }`
              : `将把「${pendingDelete.title}」的源记录移入回收站，并清除它与抽屉的关联。${
                  deleteWorkFolder ? '同时会把对应的工作文件夹移入回收站（可在回收站恢复）。' : ''
                }`
            : ''
        }
        detail={
          pendingDelete
            ? `${pendingDelete.sourcePath}${
                deleteWorkFolder && (manualWorkFolder || pendingDelete.projectPath)
                  ? `\n工作文件夹：${manualWorkFolder || pendingDelete.projectPath}`
                  : ''
              }`
            : undefined
        }
        confirmLabel={
          pendingDelete?.sourceFormat === 'codex-thread-sqlite'
            ? deleteWorkFolder
              ? '隐藏索引并删除工作文件夹'
              : '隐藏这条索引记录'
            : deleteWorkFolder
            ? '删除记录与工作文件夹'
            : '删除对话记录'
        }
        danger
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
};
