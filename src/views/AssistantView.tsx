import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  Bookmark,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  Hand,
  Image as ImageIcon,
  Loader2,
  MessageSquarePlus,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  RefreshCw,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AIModelConfig,
  AgentLiveState,
  AgentPermissionMode,
  AgentProposal,
  AppSettings,
  ApprovalDecision,
  ChatAttachment,
  ChatMessage,
  ChatSession,
} from '@shared/types';
import { AgentMemoryModal } from '../components/AgentMemoryModal';
import { AgentTimelineParts, DiffViewer } from '../components/AgentTimelineParts';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { formatBytes } from '../components/FilePreviewModal';
import { SimpleMarkdown } from '../components/SimpleMarkdown';
import { MagneticButton } from '../components/ui/MagneticButton';
import { Popover } from '../components/ui/Popover';
import { Wick } from '../components/ui/Wick';

const STARTER_PROMPTS = [
  '我以前做过哪些软件开发项目？',
  '帮我重新扫描一下全盘，看看最新有哪些独立项目',
  '联网搜一下 OpenCode 和 Cline 最新的开源特性对比',
  '把尚未归档的文件快速分类归档到合适的抽屉（直接执行）',
];

const PERMISSION_MODES: Array<{
  id: AgentPermissionMode;
  label: string;
  pillLabel: string;
  desc: string;
  danger?: boolean;
}> = [
  {
    id: 'ask',
    label: '请求批准',
    pillLabel: '请求批准',
    desc: '编辑外部文件和执行本机命令时始终询问',
  },
  {
    id: 'auto_safe',
    label: '帮我批准',
    pillLabel: '帮我批准',
    desc: '仅对检测到的风险操作请求批准',
  },
  {
    id: 'full_access',
    label: '完全访问权限',
    pillLabel: '完全访问',
    desc: '可不受限制地执行本机命令和访问你电脑上的任何文件',
    danger: true,
  },
];

interface Props {
  models: AIModelConfig[];
  activeModel: AIModelConfig | null;
  onSwitchModel: (id: number) => Promise<void>;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  activeSessionId: string | null;
  onSelectSession: (id: string | null) => void;
  activeRuns: Record<string, AgentLiveState>;
  pendingPrompt: string | null;
  onConsumePendingPrompt: () => void;
  onRefreshAll: () => Promise<void>;
  onOpenDrawer: (id: number) => void;
  onGoSettings: () => void;
  onPreview: (filePath: string) => void;
  onNotify: (msg: string) => void;
}

interface PendingConfirm {
  title: string;
  description: string;
  detail?: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

function formatTokensShort(n: number): string {
  if (n < 1000) return `${n}`;
  return `${(n / 1000).toFixed(1)}K`;
}

const ElapsedSec: React.FC<{ startedAt: number }> = React.memo(({ startedAt }) => {
  const [sec, setSec] = useState(() => Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
  useEffect(() => {
    setSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    const t = setInterval(() => {
      setSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    }, 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  return <>{sec}s</>;
});

export const AssistantView: React.FC<Props> = ({
  models,
  activeModel,
  onSwitchModel,
  settings,
  onUpdateSettings,
  activeSessionId,
  onSelectSession,
  activeRuns,
  pendingPrompt,
  onConsumePendingPrompt,
  onRefreshAll,
  onGoSettings,
  onPreview,
  onNotify,
}) => {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [confirmState, setConfirmState] = useState<PendingConfirm | null>(null);
  const [executingProposalId, setExecutingProposalId] = useState<string | null>(null);
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [resolvingApproval, setResolvingApproval] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState<number | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const [sessionsOpen, setSessionsOpen] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const permMenuRef = useRef<HTMLButtonElement | null>(null);
  const modelMenuRef = useRef<HTMLButtonElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const liveRun = activeSessionId ? activeRuns[activeSessionId] : undefined;
  const isRunning = liveRun?.status === 'running';
  const currentPermMode: AgentPermissionMode = settings.agentPermissionMode || 'auto_safe';
  const currentPermMeta =
    PERMISSION_MODES.find((m) => m.id === currentPermMode) ?? PERMISSION_MODES[1];

  // Estimate current session context tokens for top meter
  const estimatedContextTokens = useMemo(() => {
    let chars = 0;
    for (const m of messages) {
      chars += m.content.length;
      if (m.parts) {
        for (const p of m.parts) {
          if (p.type === 'tool' && p.output) chars += Math.min(p.output.length, 4500);
          else if (p.type === 'text') chars += p.text.length;
        }
      }
    }
    return Math.ceil(chars / 3.0);
  }, [messages]);

  const scrollToBottom = (force = false) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (force || isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      if (force) {
        isNearBottomRef.current = true;
        setShowScrollBottom(false);
      }
    }
  };

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 80;
    isNearBottomRef.current = near;
    setShowScrollBottom(!near);
  };

  const loadSessions = async (): Promise<ChatSession[]> => {
    let list = await window.drawerApi.listChatSessions();
    if (list.length === 0) {
      const created = await window.drawerApi.createChatSession('我的工作助手');
      list = [created];
    }
    setSessions(list);
    return list;
  };

  const loadMessages = async (sid: string) => {
    const msgs = await window.drawerApi.getChatMessages(sid);
    setMessages(msgs);
  };

  useEffect(() => {
    void loadSessions().then((list) => {
      if (!activeSessionId && list[0]) onSelectSession(list[0].id);
    });
  }, []);

  useEffect(() => {
    if (!activeSessionId) return;
    isNearBottomRef.current = true;
    setEditingMsgId(null);
    void loadMessages(activeSessionId).then(() => {
      requestAnimationFrame(() => scrollToBottom(true));
    });
  }, [activeSessionId]);

  useEffect(() => {
    if (!activeSessionId || !liveRun) return;
    if (liveRun.status === 'running' && liveRun.parts.length <= 1) {
      void loadMessages(activeSessionId);
      void loadSessions();
    } else if (liveRun.status !== 'running') {
      void loadMessages(activeSessionId);
      void loadSessions();
    }
  }, [activeSessionId, liveRun?.status, liveRun?.runId]);

  useEffect(() => {
    if (isNearBottomRef.current) scrollToBottom(false);
  }, [messages.length, liveRun?.parts.length, liveRun?.thinkingText.length, liveRun?.streamText.length]);

  useEffect(() => {
    if (!pendingPrompt) return;
    const promptToSend = pendingPrompt;
    onConsumePendingPrompt();
    void (async () => {
      let sid = activeSessionId;
      if (!sid) {
        const list = await loadSessions();
        sid = list[0]?.id ?? null;
        if (sid) onSelectSession(sid);
      }
      if (sid) await sendPrompt(sid, promptToSend, []);
    })();
  }, [pendingPrompt, activeSessionId]);

  const sendPrompt = async (sessionId: string, text: string, atts: ChatAttachment[]) => {
    const clean = text.trim() || (atts.length > 0 ? '请帮我分析上传的图片/文件内容' : '');
    if (!clean) return;
    setInput('');
    setAttachments([]);
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
    await window.drawerApi.sendAgentMessageAsync(sessionId, clean, atts.length > 0 ? atts : undefined);
    await Promise.all([loadMessages(sessionId), loadSessions()]);
    requestAnimationFrame(() => scrollToBottom(true));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSessionId || isRunning) return;
    if (!input.trim() && attachments.length === 0) return;
    void sendPrompt(activeSessionId, input, attachments);
  };

  const handleSelectPermissionMode = (mode: AgentPermissionMode) => {
    setPermMenuOpen(false);
    if (mode === currentPermMode) return;
    if (mode === 'full_access') {
      setConfirmState({
        title: '确认开启「完全访问权限」模式？',
        description:
          '开启后，AI Agent 将可以直接执行本机 PowerShell 命令与文件修改操作，不再逐条弹窗询问确认。你可以随时在聊天框左下角切回「帮我批准」或「请求批准」。',
        confirmLabel: '确认开启完全访问权限',
        danger: true,
        onConfirm: async () => {
          await onUpdateSettings({ agentPermissionMode: 'full_access' });
          onNotify('已切换为「完全访问权限」模式');
        },
      });
      return;
    }
    void onUpdateSettings({ agentPermissionMode: mode }).then(() => {
      const label = PERMISSION_MODES.find((m) => m.id === mode)?.label ?? mode;
      onNotify(`已切换为「${label}」模式`);
    });
  };

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [input]);

  const handleResolveLiveApproval = async (decision: ApprovalDecision) => {
    if (!activeSessionId || !liveRun?.pendingApproval || resolvingApproval) return;
    setResolvingApproval(true);
    try {
      await window.drawerApi.resolveAgentApproval(
        activeSessionId,
        liveRun.pendingApproval.approvalId,
        decision
      );
      onNotify(
        decision === 'allow_session'
          ? '已本会话始终允许此类操作，AI 继续执行…'
          : decision === 'allow_once'
          ? '已允许执行，AI 继续工作中…'
          : '已拒绝该操作'
      );
    } finally {
      setResolvingApproval(false);
    }
  };

  // Keyboard shortcuts for the floating approval island: Enter = allow once, Esc = deny.
  const approvalPending = Boolean(
    isRunning && liveRun?.phase === 'waiting_approval' && liveRun.pendingApproval
  );
  useEffect(() => {
    if (!approvalPending || confirmState) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void handleResolveLiveApproval('allow_once');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        void handleResolveLiveApproval('deny');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approvalPending, confirmState, activeSessionId, liveRun?.pendingApproval?.approvalId]);

  const handleCompactSession = async () => {
    if (!activeSessionId || isRunning || compacting) return;
    setCompacting(true);
    try {
      const res = await window.drawerApi.compactChatSession(activeSessionId);
      onNotify(res.message);
      await loadMessages(activeSessionId);
    } finally {
      setCompacting(false);
    }
  };

  const handleSaveEditResend = async (msgId: number) => {
    if (!activeSessionId || !editingDraft.trim() || isRunning) return;
    const draft = editingDraft.trim();
    setEditingMsgId(null);
    await window.drawerApi.editAndResendMessage(activeSessionId, msgId, draft);
    await loadMessages(activeSessionId);
  };

  const handleRegenerate = async (assistantMsgId: number) => {
    if (!activeSessionId || isRunning) return;
    await window.drawerApi.regenerateAssistantMessage(activeSessionId, assistantMsgId);
    await loadMessages(activeSessionId);
  };

  const handlePickAttachments = async () => {
    const picked = await window.drawerApi.pickChatAttachments();
    if (picked.length === 0) return;
    setAttachments((prev) => [...prev, ...picked].slice(0, 8));
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;
    const added: ChatAttachment[] = [];
    for (const file of files.slice(0, 8)) {
      const fp = window.drawerApi.getDroppedFilePath(file);
      if (fp) {
        const att = await window.drawerApi.prepareChatAttachmentFromPath(fp);
        if (att) added.push(att);
      }
    }
    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added].slice(0, 8));
      onNotify(`已添加 ${added.length} 个附件`);
    }
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items);
    const imageItems = items.filter((it) => it.type.startsWith('image/'));
    if (imageItems.length === 0) return;
    for (const item of imageItems) {
      const blob = item.getAsFile();
      if (!blob) continue;
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(blob);
      });
      if (dataUrl) {
        setAttachments((prev) =>
          [
            ...prev,
            {
              id: `paste_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: `粘贴截图_${new Date().toLocaleTimeString('zh-CN').replace(/:/g, '')}.png`,
              kind: 'image' as const,
              mimeType: blob.type || 'image/png',
              size: blob.size,
              dataUrl,
            },
          ].slice(0, 8)
        );
        onNotify('已从剪贴板粘贴图片');
      }
    }
  };

  const handleNewSession = async () => {
    const created = await window.drawerApi.createChatSession('新工作对话');
    await loadSessions();
    onSelectSession(created.id);
    setMessages([]);
  };

  const requestDeleteSession = (s: ChatSession) => {
    setConfirmState({
      title: '确认删除这条对话？',
      description: `删除对话「${s.title}」后，聊天记录将被永久清除，无法恢复（不会影响你本机的任何文件与抽屉）。`,
      confirmLabel: '确认删除',
      danger: true,
      onConfirm: async () => {
        await window.drawerApi.deleteChatSession(s.id);
        const list = await loadSessions();
        if (activeSessionId === s.id) onSelectSession(list[0]?.id ?? null);
        onNotify('已删除对话');
      },
    });
  };

  const executeProposal = async (messageId: number, prop: AgentProposal) => {
    setExecutingProposalId(prop.id);
    try {
      const res = await window.drawerApi.applyAgentProposal(messageId, prop.id);
      onNotify(res.message);
      if (activeSessionId) {
        await loadMessages(activeSessionId);
        await onRefreshAll();
      }
    } finally {
      setExecutingProposalId(null);
    }
  };

  const historyHandlersRef = useRef({
    handleSaveEditResend,
    handleRegenerate,
    executeProposal,
  });
  historyHandlersRef.current = {
    handleSaveEditResend,
    handleRegenerate,
    executeProposal,
  };

  // Memoize historical messages so typing in the composer or receiving 75ms streaming ticks
  // performs ZERO reconciliation on past turns and never re-parses historical Markdown.
  const renderedHistoryMessages = useMemo(
    () =>
      messages.map((m) => (
        <div
          key={m.id}
          className={`group/msg flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
        >
          <div
            className={
              m.role === 'user'
                ? 'max-w-[95%] rounded-card rounded-br-ctl bg-accent px-4 py-3 text-sm leading-relaxed text-accent-ink shadow-e1'
                : 'card w-full rounded-bl-ctl px-4 py-3.5 text-sm leading-relaxed'
            }
          >
            {/* User Uploaded Attachments */}
            {m.attachments && m.attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {m.attachments.map((att) =>
                  att.kind === 'image' && att.dataUrl ? (
                    <div
                      key={att.id}
                      onClick={() => att.filePath && onPreview(att.filePath)}
                      className="max-w-[180px] cursor-pointer overflow-hidden rounded-ctl border border-accent-ink/20 bg-accent-ink/10"
                    >
                      <img src={att.dataUrl} alt={att.name} className="block max-h-32 object-cover" />
                      <div className="truncate px-2 py-0.5 text-[10px] opacity-85">{att.name}</div>
                    </div>
                  ) : (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => att.filePath && onPreview(att.filePath)}
                      className="inline-flex items-center gap-1.5 rounded-ctl bg-accent-ink/15 px-2.5 py-1 text-xs transition-colors duration-200 hover:bg-accent-ink/25"
                    >
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="max-w-[180px] truncate">{att.name}</span>
                      <span className="text-[10px] opacity-70">{formatBytes(att.size)}</span>
                    </button>
                  )
                )}
              </div>
            )}

            {/* User Message (with inline Edit & Resend) */}
            {m.role === 'user' ? (
              editingMsgId === m.id ? (
                <div className="min-w-[260px] space-y-2">
                  <textarea
                    value={editingDraft}
                    onChange={(e) => setEditingDraft(e.target.value)}
                    rows={3}
                    className="w-full rounded-ctl border border-accent-ink/25 bg-accent-ink/10 p-2 text-xs text-accent-ink placeholder:text-accent-ink/60 focus:outline-none"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingMsgId(null)}
                      className="btn btn-xs bg-accent-ink/15 text-accent-ink hover:bg-accent-ink/25"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => void historyHandlersRef.current.handleSaveEditResend(m.id)}
                      className="btn btn-xs bg-accent-ink font-semibold text-accent hover:opacity-90"
                    >
                      保存并重发
                    </button>
                  </div>
                </div>
              ) : (
                <div className="whitespace-pre-wrap break-words text-[13.5px]">{m.content}</div>
              )
            ) : m.parts && m.parts.length > 0 ? (
              /* v2.0 Structured Chronological Timeline Parts! */
              <AgentTimelineParts parts={m.parts} />
            ) : (
              /* Legacy message rendering */
              <>
                {m.toolTraces && m.toolTraces.length > 0 && (
                  <details className="card-quiet mb-2.5 rounded-ctl px-3 py-1.5 text-xs">
                    <summary className="flex cursor-pointer select-none items-center gap-1.5 text-ink-3 transition-colors duration-200 hover:text-ink-1">
                      <Wrench className="h-3.5 w-3.5 shrink-0 text-positive" />
                      <span>已调用 {m.toolTraces.length} 项本地工具</span>
                    </summary>
                    <div className="mt-2 space-y-1 border-t border-line-soft pt-2">
                      {m.toolTraces.map((tr, idx) => (
                        <div key={idx} className="flex items-start gap-1.5 text-[11px] text-ink-3">
                          <Terminal className="mt-0.5 h-3 w-3 shrink-0 text-info" />
                          <span className="font-mono text-accent">{tr.tool}</span>
                          <span className="break-all">· {tr.summary}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
                {m.thinkingText && (
                  <details className="mb-3 rounded-ctl border border-accent/20 bg-accent-soft/40 px-3 py-1.5 text-xs">
                    <summary className="flex cursor-pointer items-center gap-1.5 font-medium text-accent">
                      <Brain className="h-3.5 w-3.5 shrink-0" />
                      查看 AI 思考过程（{m.thinkingText.length} 字）
                    </summary>
                    <div className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap border-t border-accent/15 pt-2 text-[12px] text-ink-3">
                      {m.thinkingText}
                    </div>
                  </details>
                )}
                <SimpleMarkdown content={m.content} />
              </>
            )}

            {/* Virtual Drawer Proposals */}
            {m.proposals && m.proposals.length > 0 && (
              <div className="mt-3 space-y-2.5 border-t border-line-soft pt-3">
                {m.proposals.map((prop) => {
                  const isBusyProp = executingProposalId === prop.id;
                  return (
                    <div
                      key={prop.id}
                      className="space-y-2 rounded-ctl border border-warn/30 bg-warn-soft/50 p-3 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-semibold text-ink-1">
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-warn" />
                            <span>{prop.title}</span>
                          </div>
                          <div className="mt-0.5 text-ink-3">{prop.reason}</div>
                        </div>
                        {prop.applied ? (
                          <span className="badge badge-positive shrink-0">
                            <CheckCircle2 /> 已收入
                          </span>
                        ) : (
                          <button
                            disabled={isBusyProp}
                            onClick={() => void historyHandlersRef.current.executeProposal(m.id, prop)}
                            className="btn btn-primary btn-sm shrink-0"
                          >
                            {isBusyProp ? (
                              <Loader2 className="animate-spin" />
                            ) : (
                              <CheckCircle2 />
                            )}
                            确认收入抽屉
                          </button>
                        )}
                      </div>
                      {prop.items && prop.items.length > 0 && (
                        <div className="space-y-1 border-l-2 border-warn/50 pl-2">
                          {prop.items.slice(0, 5).map((it) => (
                            <div
                              key={it.filePath}
                              className="truncate font-mono text-[11px] text-ink-3"
                            >
                              {it.displayName} — {it.filePath}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Referenced Paths Quick Locate */}
            {m.referencedPaths && m.referencedPaths.length > 0 && (
              <div className="mt-3 space-y-1.5 border-t border-line-soft pt-2.5">
                <div className="text-[11px] font-medium text-ink-4">关联本地路径快捷定位：</div>
                <div className="space-y-1">
                  {m.referencedPaths.map((p) => {
                    const base = p.split(/[\\/]/).filter(Boolean).pop() || p;
                    return (
                      <div
                        key={p}
                        className="flex items-center gap-2 rounded-ctl border border-line-soft bg-surface-2 px-2.5 py-1.5 text-xs"
                      >
                        <span className="max-w-[180px] truncate font-medium text-ink-1">{base}</span>
                        <span className="flex-1 truncate font-mono text-[11px] text-ink-4">{p}</span>
                        <button
                          onClick={() => onPreview(p)}
                          className="btn btn-icon btn-xs btn-ghost"
                          title="预览"
                          aria-label="预览"
                        >
                          <Eye />
                        </button>
                        <button
                          onClick={() => window.drawerApi.openFile(p)}
                          className="btn btn-icon btn-xs btn-ghost"
                          title="打开"
                          aria-label="打开"
                        >
                          <ExternalLink />
                        </button>
                        <button
                          onClick={() => window.drawerApi.showInFolder(p)}
                          className="btn btn-icon btn-xs btn-ghost"
                          title="打开所在目录"
                          aria-label="打开所在目录"
                        >
                          <FolderOpen />
                        </button>
                        <button
                          onClick={async () => {
                            await window.drawerApi.copyPath(p);
                            onNotify('已复制路径');
                          }}
                          className="btn btn-icon btn-xs btn-ghost"
                          title="复制路径"
                          aria-label="复制路径"
                        >
                          <Copy />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Per-turn Usage & Timing Footer */}
            {m.role === 'assistant' && m.usage && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2 text-[10.5px] text-ink-4">
                <span className="num font-mono">
                  {m.usage.modelName} ({m.usage.modelId}) · {m.usage.rounds} 轮 ·{' '}
                  {(m.usage.durationMs / 1000).toFixed(1)}s · ~{formatTokensShort(m.usage.totalTokens)} tokens
                </span>
              </div>
            )}
          </div>

          {/* Hover Action Row: Edit & Resend / Regenerate / Copy */}
          {!isRunning && editingMsgId !== m.id && (
            <div className="mt-1 flex items-center gap-2 px-1 text-[11px] text-ink-4 opacity-0 transition-opacity duration-200 group-hover/msg:opacity-100">
              {m.role === 'user' ? (
                <button
                  type="button"
                  onClick={() => {
                    setEditingMsgId(m.id);
                    setEditingDraft(m.content);
                  }}
                  className="inline-flex items-center gap-1 transition-colors duration-200 hover:text-ink-1"
                >
                  <Edit3 className="h-3 w-3" /> 编辑并重发
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void historyHandlersRef.current.handleRegenerate(m.id)}
                    className="inline-flex items-center gap-1 transition-colors duration-200 hover:text-ink-1"
                  >
                    <RefreshCw className="h-3 w-3" /> 重新生成
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(m.content);
                      onNotify('已复制回复内容');
                    }}
                    className="inline-flex items-center gap-1 transition-colors duration-200 hover:text-ink-1"
                  >
                    <Copy className="h-3 w-3" /> 复制
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )),
    [messages, editingMsgId, editingDraft, executingProposalId, isRunning, onPreview, onNotify]
  );

  const permCapsuleClass =
    currentPermMode === 'full_access'
      ? 'border-warn/40 bg-warn-soft text-warn hover:border-warn/60 hover:bg-warn-soft hover:text-warn'
      : currentPermMode === 'ask'
      ? 'border-line bg-surface-2 text-ink-2 hover:border-line-strong hover:bg-surface-3 hover:text-ink-1'
      : 'border-positive/30 bg-positive-soft text-positive hover:border-positive/50 hover:bg-positive-soft hover:text-positive';

  return (
    <div
      className="stage flex gap-3 p-3"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragging) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setDragging(false);
      }}
      onDrop={(e) => void handleDrop(e)}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-panel border-2 border-dashed border-accent bg-accent-soft/70">
          <div className="pop flex items-center gap-2 px-6 py-4 text-sm font-semibold text-accent">
            <Paperclip className="h-5 w-5" /> 松开即可上传图片或文档给 AI 助手分析
          </div>
        </div>
      )}

      {/* Sessions: collapsible rail — the stage keeps ~85% of the width */}
      {sessionsOpen ? (
        <aside className="flex w-60 shrink-0 animate-fade-in flex-col overflow-hidden rounded-panel border border-line-soft bg-surface shadow-e1">
          <div className="hairline-b flex items-center gap-2 p-3">
            <button
              onClick={handleNewSession}
              className="btn btn-secondary btn-sm flex-1"
            >
              <MessageSquarePlus className="text-accent" /> 新建工作对话
            </button>
            <button
              type="button"
              onClick={() => setSessionsOpen(false)}
              className="btn btn-icon btn-sm btn-ghost"
              title="收起会话列表"
              aria-label="收起会话列表"
            >
              <PanelLeftClose />
            </button>
          </div>
          <div className="flex-1 space-y-1 overflow-auto p-2">
            {sessions.map((s) => {
              const active = s.id === activeSessionId;
              const sessRunning = activeRuns[s.id]?.status === 'running';
              return (
                <div
                  key={s.id}
                  onClick={() => onSelectSession(s.id)}
                  className={`row group flex cursor-pointer items-center gap-2 rounded-ctl border px-2.5 py-2 text-xs ${
                    active
                      ? 'border-line-soft bg-surface-2 font-medium text-ink-1 shadow-e1'
                      : 'border-transparent text-ink-3 hover:bg-surface-3/60'
                  }`}
                >
                  {sessRunning && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-accent" />}
                  <span className="row-title flex-1 truncate">{s.title}</span>
                  {sessions.length > 1 && (
                    <span className="row-actions flex flex-none items-center">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          requestDeleteSession(s);
                        }}
                        className="btn btn-icon btn-xs btn-ghost hover:text-danger"
                        title="删除对话"
                        aria-label="删除对话"
                      >
                        <Trash2 />
                      </button>
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </aside>
      ) : (
        <aside className="flex w-12 shrink-0 animate-fade-in flex-col items-center gap-2 overflow-hidden rounded-panel border border-line-soft bg-surface py-3 shadow-e1">
          <button
            type="button"
            onClick={() => setSessionsOpen(true)}
            className="btn btn-icon btn-sm btn-ghost"
            title="展开会话列表"
            aria-label="展开会话列表"
          >
            <PanelLeftOpen />
          </button>
          <button
            type="button"
            onClick={handleNewSession}
            className="btn btn-icon btn-sm btn-ghost text-accent"
            title="新建工作对话"
            aria-label="新建工作对话"
          >
            <MessageSquarePlus />
          </button>
          <span className="my-1 h-px w-6 bg-line-soft" aria-hidden="true" />
          <div className="flex min-h-0 flex-1 flex-col items-center gap-1.5 overflow-auto">
            {sessions.slice(0, 12).map((s) => {
              const active = s.id === activeSessionId;
              const sessRunning = activeRuns[s.id]?.status === 'running';
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectSession(s.id)}
                  title={s.title}
                  aria-label={s.title}
                  className={`relative flex h-7 w-7 flex-none items-center justify-center rounded-ctl text-[11px] font-semibold transition-colors duration-200 ${
                    active
                      ? 'bg-accent text-accent-ink'
                      : 'bg-surface-3 text-ink-3 hover:bg-surface-2 hover:text-ink-1'
                  }`}
                >
                  {s.title.slice(0, 1)}
                  {sessRunning && (
                    <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent" />
                  )}
                </button>
              );
            })}
          </div>
        </aside>
      )}

      {/* Main Chat Pane */}
      <section className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-panel border border-line-soft bg-surface shadow-e1">
        {/* Top Bar */}
        <header className="hairline-b flex flex-wrap items-center justify-between gap-3 px-5 py-3">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 flex-none items-center justify-center rounded-ctl bg-accent-soft text-accent">
              <Sparkles className="h-4 w-4" />
            </span>
            <span className="text-sm font-semibold text-ink-1">AI 工作助手</span>
            <span className="badge badge-accent">Pi Agent Core</span>
            {isRunning && liveRun && (
              <span className="badge badge-positive">
                <Loader2 className="animate-spin" />
                第 {liveRun.currentRound}/{liveRun.maxRounds} 轮 · <ElapsedSec startedAt={liveRun.startedAt} />
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* Context Token Meter + Compact Button */}
            {messages.length > 0 && (
              <div className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line-soft bg-surface-2 px-2.5 text-[11px] text-ink-3">
                <span className="num font-mono">~{formatTokensShort(estimatedContextTokens)} tokens</span>
                {messages.length >= 2 && (
                  <button
                    type="button"
                    disabled={isRunning || compacting}
                    onClick={() => void handleCompactSession()}
                    className="btn btn-xs btn-ghost ml-1 text-accent hover:text-accent"
                    title="将当前长对话历史压缩为精简快照（等同于输入 /compact）"
                  >
                    <Minimize2 />
                    {compacting ? '压缩中…' : '压缩'}
                  </button>
                )}
              </div>
            )}

            {/* Long-Term Memory & Custom Rules Button */}
            <button
              type="button"
              onClick={() => setMemoryModalOpen(true)}
              className="chip"
              title="管理跨会话长期记忆与自定义全局规则（CLAUDE.md 风格）"
            >
              <Bookmark /> 记忆与规则
            </button>

            <button
              onClick={onGoSettings}
              className="chip"
              title="隐私策略控制发送给云端模型的内容范围"
            >
              <Shield className="text-positive" />
              {settings.privacyMode === 'metadata_only'
                ? '仅元数据'
                : settings.privacyMode === 'full_excerpt'
                ? '完整摘录'
                : '安全摘录'}
            </button>
          </div>
        </header>

        {/* Scrollable Messages */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="stage-scroll min-h-0 flex-1 px-6 py-6"
        >
          {messages.length === 0 && !isRunning ? (
            <div className="mx-auto max-w-2xl space-y-5 py-10">
              <div className="space-y-2 text-center">
                <div className="mx-auto flex h-16 w-16 items-center justify-center">
                  <Wick size={54} />
                </div>
                <h2 className="serif text-lg font-semibold text-ink-1">灯芯在等你开口</h2>
                <p className="mx-auto max-w-[54ch] text-xs leading-relaxed text-ink-3">
                  支持最多 1000 轮长程推理、每轮独立思考与工具时间线、完整跨轮工具记忆、带红绿 Diff 预览的文件编辑、代码搜索（grep/glob）、联网搜索、跨会话长期记忆与底部快捷切模型。
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {STARTER_PROMPTS.map((p) => (
                  <button
                    key={p}
                    onClick={() => activeSessionId && void sendPrompt(activeSessionId, p, [])}
                    className="card card-lift p-3.5 text-left text-xs leading-relaxed text-ink-2"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-4">
              {renderedHistoryMessages}

              {/* LIVE Streaming Chronological Timeline Card */}
              {isRunning && liveRun && (
                <div className="card space-y-3 border-accent/40 p-4 shadow-e2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-accent">
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                      <span>{liveRun.phaseLabel}</span>
                      <span className="num font-mono text-[11px] font-normal text-ink-4">
                        (第 {liveRun.currentRound}/{liveRun.maxRounds} 轮 · <ElapsedSec startedAt={liveRun.startedAt} />
                        {liveRun.usage ? ` · ~${formatTokensShort(liveRun.usage.totalTokens)} tok` : ''})
                      </span>
                    </div>
                    <button
                      onClick={() => activeSessionId && window.drawerApi.cancelAgentRun(activeSessionId)}
                      className="btn btn-xs border border-danger/40 text-danger hover:bg-danger-soft"
                    >
                      <Square className="fill-current" /> 停止生成
                    </button>
                  </div>

                  {liveRun.parts.length > 0 && (
                    <AgentTimelineParts parts={liveRun.parts} isLive />
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Floating Scroll-to-Bottom Pill */}
        {showScrollBottom && (
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="glass absolute bottom-32 right-7 z-20 inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs text-ink-1 transition-transform duration-200 hover:-translate-y-0.5"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            {isRunning ? '回到底部看实时输出' : '回到底部'}
          </button>
        )}

        {/* Composer stage: floating approval island above the liquid composer */}
        <div className="relative px-4 pb-4 pt-3">
          {/* Live Interactive 3-Button Approval Island (with Red-Green Diff!) */}
          {isRunning && liveRun?.phase === 'waiting_approval' && liveRun.pendingApproval && (
            <div className="approve-island absolute bottom-full left-4 right-4 z-20 mx-auto max-w-3xl p-3.5">
            <div className="mx-auto max-w-3xl space-y-2.5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-ink-1">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-warn" />
                    <span>{liveRun.pendingApproval.title}</span>
                    <span
                      className={`badge ${
                        liveRun.pendingApproval.riskLevel === 'high'
                          ? 'badge-danger'
                          : liveRun.pendingApproval.riskLevel === 'medium'
                          ? 'badge-warn'
                          : 'badge-neutral'
                      }`}
                    >
                      {liveRun.pendingApproval.riskLevel === 'high'
                        ? '高风险确认'
                        : liveRun.pendingApproval.riskLevel === 'medium'
                        ? '操作确认'
                        : '请求批准'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-ink-3">
                    {liveRun.pendingApproval.reason}
                  </p>
                </div>

                {/* 3-Button Codex/Claude-style Approval Controls */}
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={resolvingApproval}
                    onClick={() => void handleResolveLiveApproval('deny')}
                    className="btn btn-secondary btn-sm"
                    title="快捷键 Esc"
                  >
                    拒绝 <span className="kbd">Esc</span>
                  </button>
                  {liveRun.pendingApproval.allowSessionScope && (
                    <button
                      type="button"
                      disabled={resolvingApproval}
                      onClick={() => void handleResolveLiveApproval('allow_session')}
                      className="btn btn-sm border border-positive/40 bg-positive-soft text-positive hover:border-positive/60 hover:bg-positive-soft hover:text-positive"
                    >
                      {liveRun.pendingApproval.allowSessionLabel || '本会话始终允许此类'}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={resolvingApproval}
                    onClick={() => void handleResolveLiveApproval('allow_once')}
                    className="btn btn-primary btn-sm"
                    title="快捷键 Enter"
                  >
                    <CheckCircle2 />
                    允许本次 <span className="kbd">Enter</span>
                  </button>
                </div>
              </div>

              {liveRun.pendingApproval.command && (
                <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-ctl border border-line-soft bg-surface p-2.5 font-mono text-[11px] text-ink-2">
                  <span className="text-accent">
                    {liveRun.pendingApproval.cwd ? `PS ${liveRun.pendingApproval.cwd}> ` : 'PS> '}
                  </span>
                  {liveRun.pendingApproval.command}
                </pre>
              )}

              {liveRun.pendingApproval.diff && (
                <DiffViewer diff={liveRun.pendingApproval.diff} maxHeightClass="max-h-40" />
              )}

              {liveRun.pendingApproval.fileOp && !liveRun.pendingApproval.diff && (
                <div className="space-y-0.5 rounded-ctl border border-line-soft bg-surface p-2 font-mono text-[11px] text-ink-2">
                  <div>操作类型：{liveRun.pendingApproval.fileOp.kind}</div>
                  <div className="break-all">路径：{liveRun.pendingApproval.fileOp.sourcePath}</div>
                  {liveRun.pendingApproval.fileOp.targetPath && (
                    <div className="break-all">目标：{liveRun.pendingApproval.fileOp.targetPath}</div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Composer + Bottom Model Quick-Switcher & Permission Switcher */}
        <form onSubmit={handleSubmit}>
          <div className="glass mx-auto max-w-3xl rounded-island p-3">
            <div className={`aurora ${isRunning ? 'is-on' : ''}`} aria-hidden="true" />
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="inline-flex max-w-[240px] items-center gap-2 rounded-ctl border border-line-soft bg-surface-2 px-2.5 py-1.5 text-xs"
                  >
                    {att.kind === 'image' && att.dataUrl ? (
                      <img src={att.dataUrl} alt={att.name} className="h-7 w-7 shrink-0 rounded object-cover" />
                    ) : (
                      <FileText className="h-4 w-4 shrink-0 text-warn" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-medium text-ink-1">{att.name}</div>
                      <div className="text-[10px] text-ink-4">
                        {att.kind === 'image' ? '图片' : '文件'} · {formatBytes(att.size)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                      className="btn btn-icon btn-xs btn-ghost hover:text-danger"
                      title="移除附件"
                      aria-label="移除附件"
                    >
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-end gap-2">
              <Wick
                size={30}
                active={isRunning}
                typing={input.length > 0}
                className="mb-1 ml-0.5"
              />
              <button
                type="button"
                disabled={isRunning}
                onClick={() => void handlePickAttachments()}
                className="btn btn-icon btn-ghost"
                title="上传图片或文档给 AI（也支持拖放或 Ctrl+V 粘贴截图）"
                aria-label="上传图片或文档"
              >
                <Paperclip />
              </button>
              <textarea
                ref={composerRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => void handlePaste(e)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!isRunning && activeSessionId && (input.trim() || attachments.length > 0)) {
                      void sendPrompt(activeSessionId, input, attachments);
                    }
                  }
                }}
                disabled={isRunning}
                placeholder={
                  isRunning
                    ? 'AI 正在后台执行中，可自由往上翻看历史或切换页面…'
                    : '问 AI、搜索代码/联网、编辑本机文件，或输入 /compact 压缩上下文…（Enter 发送，Shift+Enter 换行）'
                }
                className="max-h-[168px] min-h-[36px] min-w-0 flex-1 resize-none rounded-ctl border border-line-soft bg-surface-2/70 px-3.5 py-2 text-sm leading-relaxed text-ink-1 placeholder:text-ink-4 transition-colors duration-200 focus:border-accent/60 focus:bg-surface focus:outline-none disabled:opacity-60"
              />
              {isRunning ? (
                <button
                  type="button"
                  onClick={() => activeSessionId && window.drawerApi.cancelAgentRun(activeSessionId)}
                  className="btn btn-danger"
                >
                  <Square className="fill-current" /> 停止
                </button>
              ) : (
                <MagneticButton
                  type="submit"
                  disabled={(!input.trim() && attachments.length === 0) || !activeSessionId}
                  className="btn btn-primary"
                >
                  <Send /> 发送
                </MagneticButton>
              )}
            </div>

            {/* Bottom Toolbar: Permission Mode + Model Quick-Switcher + Tips */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-ink-4">
              <div className="flex flex-wrap items-center gap-2">
                {/* Codex-style 3-mode Permission Switcher */}
                <button
                  type="button"
                  ref={permMenuRef}
                  onClick={() => {
                    setPermMenuOpen((v) => !v);
                    setModelMenuOpen(false);
                  }}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors duration-200 ${permCapsuleClass}`}
                >
                  {currentPermMode === 'ask' ? (
                    <Hand className="h-3.5 w-3.5" />
                  ) : currentPermMode === 'full_access' ? (
                    <ShieldAlert className="h-3.5 w-3.5" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  <span>{currentPermMeta.pillLabel}</span>
                  <ChevronDown className="h-3 w-3 opacity-70" />
                </button>

                <Popover
                  open={permMenuOpen}
                  anchorRef={permMenuRef}
                  onClose={() => setPermMenuOpen(false)}
                  width={320}
                  className="p-2"
                >
                  <div className="px-2.5 py-1.5 text-[11px] text-ink-4">
                    应如何批准 Drawer Agent 操作？
                  </div>
                  <div className="space-y-0.5">
                    {PERMISSION_MODES.map((m) => {
                      const active = m.id === currentPermMode;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleSelectPermissionMode(m.id)}
                          className={`flex w-full items-start gap-2.5 rounded-ctl px-2.5 py-2 text-left transition-colors duration-200 ${
                            active ? 'bg-surface-3' : 'hover:bg-surface-3/60'
                          }`}
                        >
                          <div
                            className={`mt-0.5 shrink-0 ${
                              m.danger ? 'text-warn' : 'text-ink-3'
                            }`}
                          >
                            {m.id === 'ask' ? (
                              <Hand className="h-4 w-4" />
                            ) : m.id === 'full_access' ? (
                              <ShieldAlert className="h-4 w-4" />
                            ) : (
                              <ShieldCheck className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-xs font-semibold ${
                                m.danger ? 'text-warn' : 'text-ink-1'
                              }`}
                            >
                              {m.label}
                            </div>
                            <div
                              className={`mt-0.5 text-[11px] leading-snug ${
                                m.danger ? 'text-warn/80' : 'text-ink-3'
                              }`}
                            >
                              {m.desc}
                            </div>
                          </div>
                          {active && (
                            <Check
                              className={`mt-1 h-4 w-4 shrink-0 ${
                                m.danger ? 'text-warn' : 'text-accent'
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </Popover>

                {/* Bottom Model Quick-Switcher */}
                <button
                  type="button"
                  ref={modelMenuRef}
                  onClick={() => {
                    setModelMenuOpen((v) => !v);
                    setPermMenuOpen(false);
                  }}
                  className="inline-flex h-7 max-w-[230px] items-center gap-1.5 rounded-full border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition-colors duration-200 hover:border-line-strong hover:bg-surface-3 hover:text-ink-1"
                  title="快速切换当前对话使用的 AI 模型"
                >
                  <Bot className="h-3.5 w-3.5 shrink-0 text-accent" />
                  <span className="truncate">
                    {activeModel ? activeModel.modelId : '未配置模型'}
                  </span>
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                </button>

                <Popover
                  open={modelMenuOpen}
                  anchorRef={modelMenuRef}
                  onClose={() => setModelMenuOpen(false)}
                  width={288}
                  className="p-2"
                >
                  <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] text-ink-4">
                    <span>快捷切换 AI 模型</span>
                    <button
                      type="button"
                      onClick={() => {
                        setModelMenuOpen(false);
                        onGoSettings();
                      }}
                      className="inline-flex items-center gap-1 text-accent transition-colors duration-200 hover:text-accent-hover"
                    >
                      <Settings className="h-3 w-3" /> 管理模型
                    </button>
                  </div>
                  {models.length === 0 ? (
                    <div className="p-3 text-center text-xs text-ink-4">
                      暂无已保存模型，点击右上角「管理模型」添加
                    </div>
                  ) : (
                    <div className="max-h-60 space-y-0.5 overflow-auto">
                      {models.map((mod) => {
                        const active = activeModel?.id === mod.id;
                        return (
                          <button
                            key={mod.id}
                            type="button"
                            onClick={() => {
                              setModelMenuOpen(false);
                              if (!active) void onSwitchModel(mod.id);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-ctl px-2.5 py-2 text-left text-xs transition-colors duration-200 ${
                              active
                                ? 'bg-accent-soft text-accent'
                                : 'text-ink-2 hover:bg-surface-3/70 hover:text-ink-1'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate">{mod.name}</div>
                              <div className="truncate font-mono text-[10.5px] text-ink-4">
                                {mod.modelId}
                              </div>
                            </div>
                            {active && <Check className="h-4 w-4 shrink-0 text-accent" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </Popover>
              </div>

              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1">
                  <ImageIcon className="h-3 w-3" /> 读图 / 文档 / 联网 / Diff 编辑
                </span>
              </div>
            </div>
          </div>
        </form>
        </div>
      </section>

      {/* Cross-Session Memory & Custom Rules Modal */}
      <AgentMemoryModal
        open={memoryModalOpen}
        customRules={settings.agentCustomRules || ''}
        onSaveRules={(rules) => onUpdateSettings({ agentCustomRules: rules })}
        onClose={() => setMemoryModalOpen(false)}
        onNotify={onNotify}
      />

      {/* Unified Secondary Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ''}
        description={confirmState?.description || ''}
        detail={confirmState?.detail}
        confirmLabel={confirmState?.confirmLabel}
        danger={confirmState?.danger}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => {
          const fn = confirmState?.onConfirm;
          setConfirmState(null);
          if (fn) void fn();
        }}
      />
    </div>
  );
};
