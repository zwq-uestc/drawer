import React, { useEffect, useState } from 'react';
import { FolderPlus, FilePlus2, Trash2, X } from 'lucide-react';
import type { WorkDrawer } from '@shared/types';

const COLOR_PRESETS = ['#D69A43', '#18866A', '#5B7CFA', '#C86D51', '#8B5CF6', '#0EA5E9', '#64748B'];

interface Props {
  open: boolean;
  categories: string[];
  initial?: WorkDrawer | null;
  onClose: () => void;
  onSaved: (drawer: WorkDrawer) => void;
}

export const DrawerFormModal: React.FC<Props> = ({ open, categories, initial, onClose, onSaved }) => {
  const [name, setName] = useState('');
  const defaultCategory = categories[0] || '未分类';
  const [category, setCategory] = useState(defaultCategory);
  const categoryOptions = [...new Set([...categories, category])];
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [dateLabel, setDateLabel] = useState('');
  const [color, setColor] = useState('#D69A43');
  const [pendingItems, setPendingItems] = useState<
    Array<{ filePath: string; displayName: string; itemType: 'file' | 'folder' }>
  >([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (initial) {
      setName(initial.name);
      setCategory(initial.category);
      setDescription(initial.description);
      setTagsText(initial.tags.join(', '));
      setDateLabel(initial.dateLabel);
      setColor(initial.color || '#D69A43');
      setPendingItems([]);
    } else {
      const now = new Date();
      setName('');
      setCategory(defaultCategory);
      setDescription('');
      setTagsText('');
      setDateLabel(`${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}`);
      setColor('#D69A43');
      setPendingItems([]);
    }
  }, [open, initial, defaultCategory]);

  if (!open) return null;

  const pickPaths = async (mode: 'files' | 'folder') => {
    const paths = await window.drawerApi.pickPathsForDrawer(mode);
    if (paths.length === 0) return;
    setPendingItems((prev) => {
      const seen = new Set(prev.map((x) => x.filePath.toLowerCase()));
      const additions = paths
        .filter((p) => !seen.has(p.toLowerCase()))
        .map((p) => ({
          filePath: p,
          displayName: p.split(/[\\/]/).filter(Boolean).pop() || p,
          itemType: mode === 'folder' ? ('folder' as const) : ('file' as const),
        }));
      return [...prev, ...additions];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const tags = tagsText
        .split(/[,，、\s]+/)
        .map((t) => t.trim())
        .filter(Boolean);

      let saved: WorkDrawer | null;
      if (initial) {
        saved = await window.drawerApi.updateDrawer(initial.id, {
          name: name.trim(),
          category,
          description: description.trim(),
          tags,
          dateLabel: dateLabel.trim(),
          color,
        });
        if (saved && pendingItems.length > 0) {
          saved = await window.drawerApi.addItemsToDrawer(initial.id, pendingItems);
        }
      } else {
        saved = await window.drawerApi.createDrawer({
          name: name.trim(),
          category,
          description: description.trim(),
          tags,
          dateLabel: dateLabel.trim(),
          color,
          items: pendingItems,
        });
      }
      if (saved) onSaved(saved);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="scrim flex items-center justify-center p-4" onClick={onClose}>
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="modal w-full max-w-xl overflow-hidden"
      >
        <div className="hairline-b flex items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-ink-1">
              {initial ? '编辑工作抽屉' : '新建虚拟工作抽屉'}
            </h3>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
              虚拟抽屉不会移动任何原文件，只将分散在不同盘符与目录的相关资料关联在一起。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn btn-ghost btn-icon btn-sm flex-none"
            aria-label="关闭"
          >
            <X />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="field-label">工作 / 项目名称 *</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                placeholder="例如：网站开发项目、2026年度汇报"
                className="field"
              />
            </div>
            <div>
              <label className="field-label">时间标识</label>
              <input
                value={dateLabel}
                onChange={(e) => setDateLabel(e.target.value)}
                placeholder="2026.10"
                className="field num"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label">工作分类</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="field"
              >
                {categoryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label">抽屉标签色</label>
              <div className="flex h-[38px] items-center gap-2">
                {COLOR_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    className={`h-6 w-6 flex-none rounded-full transition-transform duration-200 ease-spring ${
                      color === c
                        ? 'scale-110 ring-2 ring-accent ring-offset-2 ring-offset-surface'
                        : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={c}
                  />
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="field-label">项目简介</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="简要描述这项工作的背景、目标与核心交付物…"
              className="field"
            />
          </div>

          <div>
            <label className="field-label">标签（逗号或空格分隔）</label>
            <input
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="前端, 客户报价, 跨目录"
              className="field"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="field-label mb-0">
                {initial ? '追加跨目录关联文件/文件夹' : '初始关联文件/文件夹'}
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => pickPaths('files')}
                  className="btn btn-secondary btn-xs"
                >
                  <FilePlus2 /> 选择文件
                </button>
                <button
                  type="button"
                  onClick={() => pickPaths('folder')}
                  className="btn btn-secondary btn-xs"
                >
                  <FolderPlus /> 选择目录
                </button>
              </div>
            </div>
            {pendingItems.length > 0 && (
              <div className="card-quiet max-h-36 space-y-1 overflow-y-auto p-2">
                {pendingItems.map((it) => (
                  <div
                    key={it.filePath}
                    className="row flex items-center gap-2 rounded-ctl px-1.5 py-1 text-xs hover:bg-surface"
                  >
                    <span className="badge badge-neutral flex-none">
                      {it.itemType === 'folder' ? '目录' : '文件'}
                    </span>
                    <span className="truncate font-medium text-ink-1">{it.displayName}</span>
                    <span className="flex-1 truncate font-mono text-[11px] text-ink-4">
                      {it.filePath}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPendingItems((p) => p.filter((x) => x.filePath !== it.filePath))}
                      className="btn btn-ghost btn-icon btn-xs flex-none hover:bg-danger-soft hover:text-danger"
                      aria-label="移除"
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="hairline-t flex items-center justify-end gap-2 bg-surface-2 px-5 py-3.5">
          <button type="button" onClick={onClose} className="btn btn-secondary btn-sm">
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="btn btn-primary btn-sm"
          >
            {saving ? '保存中…' : initial ? '保存修改' : '创建抽屉'}
          </button>
        </div>
      </form>
    </div>
  );
};
