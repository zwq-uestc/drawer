import React, { useEffect, useState } from 'react';
import { Bookmark, Plus, Save, Sparkles, Trash2, X } from 'lucide-react';
import type { AgentMemory } from '@shared/types';

interface Props {
  open: boolean;
  customRules: string;
  onSaveRules: (rules: string) => Promise<void>;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export const AgentMemoryModal: React.FC<Props> = ({
  open,
  customRules,
  onSaveRules,
  onClose,
  onNotify,
}) => {
  const [rulesDraft, setRulesDraft] = useState(customRules);
  const [savingRules, setSavingRules] = useState(false);
  const [memories, setMemories] = useState<AgentMemory[]>([]);
  const [newContent, setNewContent] = useState('');
  const [newCategory, setNewCategory] = useState('偏好');

  const loadMemories = async () => {
    const list = await window.drawerApi.listAgentMemories();
    setMemories(list);
  };

  useEffect(() => {
    if (!open) return;
    setRulesDraft(customRules);
    void loadMemories();
  }, [open, customRules]);

  if (!open) return null;

  const handleSaveRules = async () => {
    setSavingRules(true);
    try {
      await onSaveRules(rulesDraft);
      onNotify('已保存全局 Agent 规则，后续所有对话自动生效');
    } finally {
      setSavingRules(false);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newContent.trim()) return;
    await window.drawerApi.addAgentMemory(newContent.trim(), newCategory);
    setNewContent('');
    await loadMemories();
    onNotify('已添加长期记忆');
  };

  const handleDeleteMemory = async (id: number) => {
    await window.drawerApi.deleteAgentMemory(id);
    await loadMemories();
    onNotify('已删除该条记忆');
  };

  return (
    <div className="scrim z-50 flex items-center justify-center p-4">
      <div className="modal flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden">
        {/* Header */}
        <div className="hairline-b flex items-center justify-between px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 flex-none items-center justify-center rounded-ctl bg-accent-soft text-accent">
              <Bookmark className="h-3.5 w-3.5" />
            </span>
            <h3 className="truncate text-sm font-semibold text-ink-1">
              跨会话长期记忆与自定义规则（类似 CLAUDE.md）
            </h3>
          </div>
          <button
            onClick={onClose}
            className="btn btn-icon btn-sm btn-ghost"
            title="关闭"
            aria-label="关闭"
          >
            <X />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-auto p-5">
          {/* Custom Global Rules */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label className="field-label mb-0">
                全局自定义规则（每次新对话自动注入 System Prompt）
              </label>
              <button
                type="button"
                disabled={savingRules}
                onClick={() => void handleSaveRules()}
                className="btn btn-primary btn-sm shrink-0"
              >
                <Save />
                {savingRules ? '保存中…' : '保存规则'}
              </button>
            </div>
            <textarea
              value={rulesDraft}
              onChange={(e) => setRulesDraft(e.target.value)}
              rows={4}
              placeholder={`例如：\n- 我的主力代码项目都在 E:\\Projects 和 C:\\Users\\Administrator\\.gemini\\antigravity\\scratch\n- 回答尽量简洁直接，先给结论再给细节\n- 修改代码前优先展示 diff，不要动 .env 文件`}
              className="field leading-relaxed"
            />
          </div>

          {/* Long-term Memories */}
          <div className="hairline-t space-y-2.5 pt-4">
            <div className="flex items-center justify-between">
              <span className="field-label mb-0">
                长期记忆条目（{memories.length} 条 · 对话中 AI 也可自动记录）
              </span>
            </div>

            <form onSubmit={handleAddMemory} className="flex items-center gap-2">
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="field w-auto shrink-0"
              >
                <option value="偏好">偏好</option>
                <option value="目录习惯">目录习惯</option>
                <option value="工作规范">工作规范</option>
                <option value="项目背景">项目背景</option>
              </select>
              <input
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder="手动添加一条记忆，例如：我常用 Python + React 开发…"
                className="field flex-1"
              />
              <button
                type="submit"
                disabled={!newContent.trim()}
                className="btn btn-primary btn-sm h-[38px] shrink-0"
              >
                <Plus /> 添加
              </button>
            </form>

            {memories.length === 0 ? (
              <div className="empty py-8">
                <strong>还没有长期记忆</strong>
                <span>
                  你可以手动添加，或在聊天时告诉 AI「记住我以后都用 xxx」。
                </span>
              </div>
            ) : (
              <div className="space-y-1.5">
                {memories.map((m) => (
                  <div
                    key={m.id}
                    className="card-quiet flex items-start justify-between gap-2 rounded-ctl px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span className="badge badge-accent">{m.category}</span>
                        {m.source === 'agent' && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-positive">
                            <Sparkles className="h-2.5 w-2.5" /> AI 自动记住
                          </span>
                        )}
                      </div>
                      <div className="leading-relaxed text-ink-2">{m.content}</div>
                    </div>
                    <button
                      onClick={() => void handleDeleteMemory(m.id)}
                      className="btn btn-icon btn-xs btn-ghost shrink-0 hover:text-danger"
                      title="删除记忆"
                      aria-label="删除记忆"
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
