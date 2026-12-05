import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Calendar,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  GitMerge,
  HardDrive,
  MessagesSquare,
  Plus,
  Scissors,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ExternalConversation,
  ExternalConversationMessage,
  WorkDrawer,
} from '@shared/types';
import { ConfirmDialog } from './ConfirmDialog';
import { FileTypeIcon, formatBytes } from './FilePreviewModal';
import { SimpleMarkdown } from './SimpleMarkdown';
import { Segmented } from './ui/Segmented';
import type { SegOption } from './ui/Segmented';

interface Props {
  drawer: WorkDrawer;
  allDrawers: WorkDrawer[];
  onClose: () => void;
  onEdit: (drawer: WorkDrawer) => void;
  onUpdated: (drawer: WorkDrawer) => void;
  onDeleted: (id: number) => void;
  onPreview: (filePath: string) => void;
  onAskAiFindRelated?: (drawer: WorkDrawer) => void;
  onNotify: (msg: string) => void;
}

export const DrawerDetailPanel: React.FC<Props> = ({
  drawer,
  allDrawers,
  onClose,
  onEdit,
  onUpdated,
  onDeleted,
  onPreview,
  onAskAiFindRelated,
  onNotify,
}) => {
  const [tab, setTab] = useState<'files' | 'timeline' | 'conversations'>('files');
  const [conversations, setConversations] = useState<ExternalConversation[]>([]);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachQuery, setAttachQuery] = useState('');
  const [attachList, setAttachList] = useState<ExternalConversation[]>([]);
  const [previewConversation, setPreviewConversation] = useState<ExternalConversation | null>(null);
  const [previewMessages, setPreviewMessages] = useState<ExternalConversationMessage[]>([]);
  const [refreshingAi, setRefreshingAi] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState<number>(0);
  const [splitMode, setSplitMode] = useState(false);
  const [splitSelectedIds, setSplitSelectedIds] = useState<number[]>([]);
  const [splitName, setSplitName] = useState('');
  const [newMilestone, setNewMilestone] = useState('');
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    detail?: string;
    confirmLabel?: string;
    danger?: boolean;
    run: () => Promise<void>;
  } | null>(null);

  const items = drawer.items ?? [];
  const timeline = drawer.timeline ?? [];
  const otherDrawers = allDrawers.filter((d) => d.id !== drawer.id);

  useEffect(() => {
    let cancelled = false;
    void window.drawerApi.listDrawerConversations(drawer.id).then((list) => {
      if (!cancelled) setConversations(list);
    });
    return () => {
      cancelled = true;
    };
  }, [drawer.id, drawer.updatedAt]);

  useEffect(() => {
    if (!attachOpen) return;
    let cancelled = false;
    void window.drawerApi
      .listExternalConversations({ query: attachQuery.trim() || undefined, limit: 500 })
      .then((list) => {
        if (!cancelled) setAttachList(list);
      });
    return () => {
      cancelled = true;
    };
  }, [attachOpen, attachQuery]);

  const reloadConversations = async () => {
    setConversations(await window.drawerApi.listDrawerConversations(drawer.id));
  };

  const handleAttachConversation = async (conversation: ExternalConversation) => {
    await window.drawerApi.attachConversationToDrawer(conversation.id, drawer.id);
    await reloadConversations();
    const updated = await window.drawerApi.getDrawer(drawer.id);
    if (updated) onUpdated(updated);
    onNotify(`已把「${conversation.title}」归入当前抽屉`);
  };

  const handleDetachConversation = async (conversation: ExternalConversation) => {
    await window.drawerApi.detachConversationFromDrawer(conversation.id, drawer.id);
    await reloadConversations();
    const updated = await window.drawerApi.getDrawer(drawer.id);
    if (updated) onUpdated(updated);
    onNotify('已从当前抽屉移除该对话（对话记录保留）');
  };

  const handlePreviewConversation = async (conversation: ExternalConversation) => {
    setPreviewConversation(conversation);
    setPreviewMessages([]);
    const res = await window.drawerApi.getExternalConversationMessages(conversation.id);
    setPreviewMessages(res.messages);
  };

  const handlePickAdd = async (mode: 'files' | 'folder') => {
    const paths = await window.drawerApi.pickPathsForDrawer(mode);
    if (paths.length === 0) return;
    const updated = await window.drawerApi.addItemsToDrawer(
      drawer.id,
      paths.map((p) => ({ filePath: p, itemType: mode === 'folder' ? 'folder' : 'file' }))
    );
    if (updated) {
      onUpdated(updated);
      onNotify(`已关联 ${paths.length} 个${mode === 'folder' ? '目录' : '文件'}（原文件位置未变动）`);
    }
  };

  const handleRemoveItem = (itemId: number, displayName: string, filePath: string) => {
    setConfirmAction({
      title: '确认从虚拟抽屉移除关联？',
      description: `将「${displayName}」移出当前工作抽屉（不会删除或移动磁盘上的原文件）。`,
      detail: filePath,
      confirmLabel: '确认移除',
      danger: false,
      run: async () => {
        await window.drawerApi.removeItemFromDrawer(drawer.id, itemId);
        const updated = await window.drawerApi.getDrawer(drawer.id);
        if (updated) onUpdated(updated);
        onNotify('已从虚拟抽屉移除关联（原文件保留在磁盘中）');
      },
    });
  };

  const handleRefreshAi = async () => {
    setRefreshingAi(true);
    try {
      const updated = await window.drawerApi.refreshDrawerDossier(drawer.id, true);
      if (updated) {
        onUpdated(updated);
        onNotify('工作档案摘要已刷新');
      }
    } finally {
      setRefreshingAi(false);
    }
  };

  const handleToggleArchive = async () => {
    const nextStatus = drawer.status === 'archived' ? 'active' : 'archived';
    const updated = await window.drawerApi.updateDrawer(drawer.id, { status: nextStatus });
    if (updated) {
      onUpdated(updated);
      onNotify(nextStatus === 'archived' ? '已归档该工作抽屉' : '已恢复为活跃抽屉');
    }
  };

  const handleDelete = () => {
    setConfirmAction({
      title: '确认删除这个工作抽屉？',
      description: `删除虚拟抽屉「${drawer.name}」后，该抽屉的摘要、标签与关联记录将被清除（磁盘上的原始文件与目录完全不受影响）。`,
      confirmLabel: '确认删除抽屉',
      danger: true,
      run: async () => {
        await window.drawerApi.deleteDrawer(drawer.id);
        onDeleted(drawer.id);
        onNotify('已删除虚拟抽屉（原文件未受任何影响）');
      },
    });
  };

  const handleMerge = () => {
    if (!mergeTargetId) return;
    const target = otherDrawers.find((d) => d.id === mergeTargetId);
    setConfirmAction({
      title: '确认合并工作抽屉？',
      description: `将「${drawer.name}」的全部关联项并入「${target?.name ?? '目标抽屉'}」，合并后「${drawer.name}」会被移除（原文件位置不变）。`,
      confirmLabel: '确认合并',
      danger: false,
      run: async () => {
        const merged = await window.drawerApi.mergeDrawers(drawer.id, mergeTargetId);
        if (merged) {
          setShowMerge(false);
          onUpdated(merged);
          onNotify(`已合并到「${merged.name}」`);
        }
      },
    });
  };

  const handleSplit = async () => {
    if (splitSelectedIds.length === 0) return;
    const created = await window.drawerApi.splitDrawer(
      drawer.id,
      splitName.trim() || `${drawer.name}（子抽屉）`,
      splitSelectedIds
    );
    if (created) {
      setSplitMode(false);
      setSplitSelectedIds([]);
      setSplitName('');
      onUpdated(created);
      onNotify(`已拆分出新工作抽屉「${created.name}」`);
    }
  };

  const handleAddMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMilestone.trim()) return;
    await window.drawerApi.addTimelineEvent(drawer.id, {
      eventDate: new Date().toISOString().slice(0, 10),
      title: newMilestone.trim(),
      detail: '手动记录的工作节点',
      eventType: 'milestone',
    });
    setNewMilestone('');
    const updated = await window.drawerApi.getDrawer(drawer.id);
    if (updated) onUpdated(updated);
  };

  const handleOpen = async (p: string) => {
    const res = await window.drawerApi.openFile(p);
    if (!res.ok) onNotify(res.error || '打开失败');
  };

  const handleLocate = async (p: string) => {
    const res = await window.drawerApi.showInFolder(p);
    if (!res.ok) onNotify(res.error || '定位失败');
  };

  const handleCopy = async (p: string) => {
    await window.drawerApi.copyPath(p);
    onNotify('已复制完整路径');
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <header className="hairline-b flex-none px-5 pb-4 pt-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="h-2.5 w-2.5 flex-none rounded-full"
                style={{ backgroundColor: drawer.color || '#6459DD' }}
              />
              <h2 className="truncate text-[17px] font-semibold leading-tight tracking-[-0.012em] text-ink-1">
                {drawer.name}
              </h2>
              <span className="badge badge-neutral">{drawer.category}</span>
              {drawer.status === 'archived' && <span className="badge badge-warn">已归档</span>}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-ink-3">
              <span className="inline-flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5 flex-none text-ink-4" />{' '}
                {drawer.dateLabel || '未标注日期'}
              </span>
              <span className="inline-flex items-center gap-1">
                <HardDrive className="h-3.5 w-3.5 flex-none text-ink-4" /> 跨盘符：
                {drawer.drives.join(' / ') || '暂无'}
              </span>
              <span className="num">{drawer.itemCount} 个关联项</span>
            </div>
          </div>

          <div className="flex flex-none items-center gap-0.5">
            <button
              onClick={() => onEdit(drawer)}
              className="btn btn-ghost btn-icon btn-sm"
              title="编辑抽屉信息"
            >
              <Edit3 />
            </button>
            <button
              onClick={handleToggleArchive}
              className="btn btn-ghost btn-icon btn-sm"
              title={drawer.status === 'archived' ? '取消归档' : '归档抽屉'}
            >
              <Archive />
            </button>
            <button
              onClick={handleDelete}
              className="btn btn-ghost btn-icon btn-sm hover:bg-danger-soft hover:text-danger"
              title="删除虚拟抽屉（不删除本地文件）"
            >
              <Trash2 />
            </button>
            <button
              onClick={onClose}
              className="btn btn-ghost btn-icon btn-sm"
              title="关闭详情"
            >
              <X />
            </button>
          </div>
        </div>

        {/* Tags */}
        {drawer.tags.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <Tag className="h-3 w-3 flex-none text-ink-4" />
            {drawer.tags.map((t) => (
              <span key={t} className="badge badge-accent">
                {t}
              </span>
            ))}
          </div>
        )}
      </header>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {/* Work Dossier Summary */}
        <section className="card-quiet p-4">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-ink-4">
              工作档案简介
            </span>
            <button
              onClick={handleRefreshAi}
              disabled={refreshingAi}
              className="btn btn-secondary btn-xs"
            >
              <Sparkles className="text-accent" />
              {refreshingAi ? '梳理中…' : 'AI 刷新档案'}
            </button>
          </div>
          <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-2">
            {drawer.summary || drawer.description || '点击「AI 刷新档案」或编辑按钮补充项目简介。'}
          </p>
        </section>

        {/* Sub-tabs & Operations */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            ariaLabel="抽屉详情"
            value={tab}
            onChange={setTab}
            options={[
              {
                id: 'files',
                label: (
                  <>
                    关联文件 <span className="num text-ink-4">({items.length})</span>
                  </>
                ),
              },
              {
                id: 'timeline',
                label: (
                  <>
                    工作时间线 <span className="num text-ink-4">({timeline.length})</span>
                  </>
                ),
              },
              {
                id: 'conversations',
                label: (
                  <>
                    关联对话 <span className="num text-ink-4">({conversations.length})</span>
                  </>
                ),
              },
            ] as SegOption<'files' | 'timeline' | 'conversations'>[]}
          />

          <div className="flex flex-wrap items-center gap-1.5">
            {onAskAiFindRelated && (
              <button
                onClick={() => onAskAiFindRelated(drawer)}
                className="btn btn-secondary btn-xs"
                title="让 AI 在全盘范围内为该项目补充寻找散落的相关文件与资料"
              >
                <Sparkles className="text-accent" /> AI 找相关文件
              </button>
            )}
            <button
              onClick={() => handlePickAdd('files')}
              className="btn btn-secondary btn-xs"
            >
              <FilePlus2 /> 关联文件
            </button>
            <button
              onClick={() => handlePickAdd('folder')}
              className="btn btn-secondary btn-xs"
            >
              <FolderPlus /> 关联目录
            </button>
            {otherDrawers.length > 0 && (
              <button
                onClick={() => {
                  setShowMerge((v) => !v);
                  setSplitMode(false);
                }}
                className={`btn btn-icon btn-xs ${showMerge ? 'btn-primary' : 'btn-secondary'}`}
                title="合并到另一个抽屉"
              >
                <GitMerge />
              </button>
            )}
            {items.length >= 2 && (
              <button
                onClick={() => {
                  setSplitMode((v) => !v);
                  setShowMerge(false);
                  setSplitSelectedIds([]);
                }}
                className={`btn btn-icon btn-xs ${splitMode ? 'btn-primary' : 'btn-secondary'}`}
                title="拆分为新抽屉"
              >
                <Scissors />
              </button>
            )}
          </div>
        </div>

        {/* Merge Bar */}
        {showMerge && (
          <div className="card-quiet flex flex-wrap items-center gap-2 p-3 text-xs">
            <span className="font-medium text-ink-2">将当前抽屉合并至：</span>
            <select
              value={mergeTargetId}
              onChange={(e) => setMergeTargetId(Number(e.target.value))}
              className="field h-8 min-w-[140px] flex-1 text-xs"
            >
              <option value={0}>选择目标抽屉…</option>
              {otherDrawers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}（{d.category}）
                </option>
              ))}
            </select>
            <button
              onClick={handleMerge}
              disabled={!mergeTargetId}
              className="btn btn-primary btn-sm"
            >
              确认合并
            </button>
          </div>
        )}

        {/* Split Bar */}
        {splitMode && (
          <div className="card-quiet space-y-2 p-3 text-xs">
            <div className="font-medium text-ink-2">
              勾选下方要移出的关联项，拆分为新的虚拟抽屉（不移动原文件）：
            </div>
            <div className="flex items-center gap-2">
              <input
                value={splitName}
                onChange={(e) => setSplitName(e.target.value)}
                placeholder="输入新抽屉名称…"
                className="field h-8 flex-1 text-xs"
              />
              <button
                onClick={handleSplit}
                disabled={splitSelectedIds.length === 0}
                className="btn btn-primary btn-sm num"
              >
                拆分 ({splitSelectedIds.length})
              </button>
            </div>
          </div>
        )}

        {/* Files Tab */}
        {tab === 'files' ? (
          items.length === 0 ? (
            <div className="empty">
              <strong>还没有关联文件或目录</strong>
              <span>点击上方「关联文件 / 关联目录」即可添加跨盘符资料。</span>
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((item) => (
                <div key={item.id} className="row card p-3">
                  <div className="flex items-start gap-2.5">
                    {splitMode && (
                      <input
                        type="checkbox"
                        checked={splitSelectedIds.includes(item.id)}
                        onChange={(e) =>
                          setSplitSelectedIds((prev) =>
                            e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                          )
                        }
                        className="mt-2 h-3.5 w-3.5 flex-none accent-accent"
                      />
                    )}
                    <span className="row-dot mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-ctl border border-line bg-surface-2">
                      <FileTypeIcon type={item.fileType} className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => onPreview(item.filePath)}
                          className="row-title truncate text-left text-[13px] font-semibold text-ink-2"
                        >
                          {item.displayName}
                        </button>
                        <span className="badge badge-neutral font-mono">{item.drive}</span>
                        {item.role && <span className="badge badge-positive">{item.role}</span>}
                        {!item.existsFlag && (
                          <span className="badge badge-danger">
                            <AlertTriangle /> 路径已失效
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 break-all font-mono text-[11px] text-ink-4">
                        {item.filePath}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="num text-[11px] text-ink-4">
                          {item.itemType === 'folder' ? '文件夹' : formatBytes(item.size)}
                          {item.mtime ? ` · ${new Date(item.mtime).toLocaleDateString('zh-CN')}` : ''}
                        </span>
                        <div className="row-actions flex items-center gap-1">
                          <button
                            onClick={() => onPreview(item.filePath)}
                            className="btn btn-ghost btn-xs"
                            title="内置预览"
                          >
                            <Eye /> 预览
                          </button>
                          <button
                            onClick={() => handleOpen(item.filePath)}
                            className="btn btn-ghost btn-xs"
                            title="一键打开"
                          >
                            <ExternalLink /> 打开
                          </button>
                          <button
                            onClick={() => handleLocate(item.filePath)}
                            className="btn btn-ghost btn-xs"
                            title="打开所在文件夹"
                          >
                            <FolderOpen /> 定位
                          </button>
                          <button
                            onClick={() => handleCopy(item.filePath)}
                            className="btn btn-ghost btn-icon btn-xs"
                            title="复制完整路径"
                          >
                            <Copy />
                          </button>
                          <button
                            onClick={() => handleRemoveItem(item.id, item.displayName, item.filePath)}
                            className="btn btn-ghost btn-icon btn-xs hover:bg-danger-soft hover:text-danger"
                            title="移除关联（不删原文件）"
                          >
                            <X />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : tab === 'timeline' ? (
          /* Timeline Tab */
          <div className="space-y-3">
            <form onSubmit={handleAddMilestone} className="flex gap-2">
              <input
                value={newMilestone}
                onChange={(e) => setNewMilestone(e.target.value)}
                placeholder="记录一条工作里程碑或交接备注…"
                className="field h-8 flex-1 text-xs"
              />
              <button
                type="submit"
                disabled={!newMilestone.trim()}
                className="btn btn-primary btn-sm"
              >
                <Plus /> 记录
              </button>
            </form>

            <div className="tl">
              {timeline.map((ev) => (
                <div
                  key={ev.id}
                  className="row tl-row relative rounded-ctl px-2 py-1.5 hover:bg-surface-2"
                >
                  <span
                    className={`tl-node ${
                      ev.eventType === 'ai_note'
                        ? 'border-positive bg-positive-soft'
                        : ev.eventType === 'milestone' || ev.eventType === 'created'
                        ? 'border-warn bg-warn-soft'
                        : ''
                    }`}
                    style={{ ['--tl-node-top' as string]: '8px' }}
                  />
                  <div className="num flex items-center gap-1 font-mono text-[11px] text-ink-4">
                    <Clock className="h-3 w-3 flex-none" /> {ev.eventDate}
                  </div>
                  <div className="mt-0.5 text-xs font-medium text-ink-1">{ev.title}</div>
                  {ev.detail && (
                    <div className="mt-0.5 break-all text-[11px] text-ink-3">{ev.detail}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : (
          /* Associated external agent conversations */
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] leading-relaxed text-ink-4">
                把 Claude Code / Codex / Antigravity 等 Agent 的对话归入这个抽屉，只建立关联，不移动对话文件。
              </p>
              <button
                onClick={() => setAttachOpen(true)}
                className="btn btn-primary btn-xs flex-none"
              >
                <Plus /> 关联对话
              </button>
            </div>

            {conversations.length === 0 ? (
              <div className="empty">
                <strong>还没有关联对话</strong>
                <span>点击上方「关联对话」从本机 Agent 记录中选择。</span>
              </div>
            ) : (
              <div className="space-y-2">
                {conversations.map((conversation) => (
                  <div
                    key={conversation.id}
                    className="row card flex items-start gap-2.5 p-3"
                  >
                    <span className="row-dot mt-0.5 flex h-6 w-6 flex-none items-center justify-center rounded-ctl border border-line bg-surface-2">
                      <MessagesSquare className="h-3.5 w-3.5 text-positive" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <button
                        onClick={() => void handlePreviewConversation(conversation)}
                        className="row-title line-clamp-2 text-left text-[13px] font-semibold text-ink-2"
                      >
                        {conversation.title}
                      </button>
                      <div className="num mt-0.5 flex flex-wrap items-center gap-2 text-[10.5px] text-ink-4">
                        <span>{conversation.agentName}</span>
                        <span>{conversation.messageCount} 条消息</span>
                        <span>{new Date(conversation.updatedAt).toLocaleDateString('zh-CN')}</span>
                      </div>
                      {conversation.projectPath && (
                        <div className="mt-0.5 truncate font-mono text-[10.5px] text-ink-4">
                          {conversation.projectPath}
                        </div>
                      )}
                    </div>
                    <div className="row-actions flex-none">
                      <button
                        onClick={() => void handleDetachConversation(conversation)}
                        className="btn btn-ghost btn-icon btn-xs hover:bg-danger-soft hover:text-danger"
                        title="从抽屉移除（不删除对话）"
                      >
                        <X />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {attachOpen && (
        <div
          className="scrim flex items-center justify-center p-6"
          onClick={() => setAttachOpen(false)}
        >
          <div
            className="modal flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="hairline-b flex items-center justify-between gap-2 px-5 py-3.5">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-ink-1">
                <MessagesSquare className="h-4 w-4 flex-none text-accent" /> 选择要归入当前抽屉的对话
              </div>
              <button
                onClick={() => setAttachOpen(false)}
                className="btn btn-ghost btn-icon btn-sm"
                aria-label="关闭"
              >
                <X />
              </button>
            </div>
            <div className="hairline-b px-5 py-2.5">
              <input
                autoFocus
                value={attachQuery}
                onChange={(e) => setAttachQuery(e.target.value)}
                placeholder="搜索对话名字或工作目录…"
                className="field h-9 text-xs"
              />
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {attachList.filter((c) => !conversations.some((x) => x.id === c.id)).length === 0 ? (
                <div className="empty">
                  <span>没有可关联的对话了。</span>
                </div>
              ) : (
                attachList
                  .filter((c) => !conversations.some((x) => x.id === c.id))
                  .map((conversation) => (
                    <button
                      key={conversation.id}
                      onClick={() => void handleAttachConversation(conversation)}
                      className="row w-full rounded-ctl border border-transparent px-3 py-2 text-left hover:border-line hover:bg-surface-2"
                    >
                      <div className="line-clamp-1 text-xs font-medium text-ink-1">
                        {conversation.title}
                      </div>
                      <div className="mt-0.5 truncate text-[10.5px] text-ink-4">
                        {conversation.agentName} · {conversation.projectPath || conversation.sourcePath}
                      </div>
                    </button>
                  ))
              )}
            </div>
          </div>
        </div>
      )}

      {previewConversation && (
        <div
          className="scrim flex items-center justify-center p-6"
          onClick={() => setPreviewConversation(null)}
        >
          <div
            className="modal flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="hairline-b flex items-start justify-between gap-2 px-5 py-3.5">
              <div className="min-w-0">
                <div className="line-clamp-2 text-sm font-semibold text-ink-1">
                  {previewConversation.title}
                </div>
                <div className="num mt-0.5 text-[10.5px] text-ink-4">
                  {previewConversation.agentName} · {previewConversation.messageCount} 条消息
                </div>
              </div>
              <button
                onClick={() => setPreviewConversation(null)}
                className="btn btn-ghost btn-icon btn-sm flex-none"
                aria-label="关闭"
              >
                <X />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-canvas p-4">
              {previewMessages.length === 0 ? (
                <div className="empty">
                  <span>没有可解析的文本消息。</span>
                </div>
              ) : (
                previewMessages.map((m, idx) => (
                  <div key={idx} className={`p-2.5 ${m.role === 'user' ? 'card' : 'card-quiet'}`}>
                    <div className="mb-1.5">
                      <span
                        className={`badge ${m.role === 'user' ? 'badge-neutral' : 'badge-accent'}`}
                      >
                        {m.role === 'user' ? '用户' : m.role === 'assistant' ? 'AI' : m.role}
                      </span>
                    </div>
                    <div className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-2">
                      <SimpleMarkdown content={m.text} />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.title || ''}
        description={confirmAction?.description || ''}
        detail={confirmAction?.detail}
        confirmLabel={confirmAction?.confirmLabel}
        danger={confirmAction?.danger}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          const run = confirmAction?.run;
          setConfirmAction(null);
          if (run) void run();
        }}
      />
    </div>
  );
};
