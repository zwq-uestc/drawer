import React, { useState } from 'react';
import { ListFilter, Save } from 'lucide-react';
import type { AppSettings, WorkDrawer, WorkPulseSettings } from '@shared/types';

interface Props {
  drawers: WorkDrawer[];
  settings: AppSettings;
  onSettingsUpdated: (next: AppSettings) => void;
  onNotify: (message: string) => void;
}

export const DrawerDisplaySettings: React.FC<Props> = ({
  drawers,
  settings,
  onSettingsUpdated,
  onNotify,
}) => {
  const [categoryDraft, setCategoryDraft] = useState<string>();
  const [includeOtherDraft, setIncludeOtherDraft] = useState<boolean>();
  const [pulseDraft, setPulseDraft] = useState<WorkPulseSettings | null>();
  const [saving, setSaving] = useState(false);

  const categoryText = categoryDraft ?? settings.categories.join('，');
  const categories = [...new Set(categoryText.split(/[,，\n]+/).map((label) => label.trim()).filter(Boolean))];
  const includeOther = includeOtherDraft ?? settings.showOtherDrawerCategories ?? true;
  const pulse = pulseDraft === undefined ? settings.workPulse ?? null : pulseDraft;
  const availableCategories = [...new Set([
    ...categories,
    ...drawers.map((drawer) => drawer.category || '未分类'),
    ...(pulse?.categories ?? []),
  ])];

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    try {
      const updated = await window.drawerApi.updateSettings({
        categories,
        showOtherDrawerCategories: includeOther,
        workPulse: pulse,
      });
      onSettingsUpdated(updated);
      setCategoryDraft(undefined);
      setIncludeOtherDraft(undefined);
      setPulseDraft(undefined);
      onNotify('分类与工作脉搏设置已保存');
    } catch {
      onNotify('分类与工作脉搏设置保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="card space-y-4 p-5" aria-labelledby="drawer-display-heading">
      <h2 id="drawer-display-heading" className="flex items-center gap-2 text-[14px] font-semibold text-ink-1">
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
          <ListFilter className="h-4 w-4" />
        </span>
        工作分类与工作脉搏
      </h2>

      <form onSubmit={save}>
        <fieldset disabled={saving} className="space-y-4 text-[12px]">
          <div>
            <label className="field-label" htmlFor="drawer-category-presets">首页分类名称与顺序</label>
            <textarea
              id="drawer-category-presets"
              value={categoryText}
              onChange={(event) => setCategoryDraft(event.target.value)}
              rows={2}
              className="field"
              aria-describedby="drawer-category-hint"
            />
            <p id="drawer-category-hint" className="mt-1 text-[11px] text-ink-3">
              用逗号或换行分隔。首页标签和新建抽屉的分类选项按输入顺序显示。
            </p>
            <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-ink-2">
              <input
                type="checkbox"
                checked={includeOther}
                onChange={(event) => setIncludeOtherDraft(event.target.checked)}
                className="accent-accent"
              />
              自动在首页补充已有抽屉的其他分类
            </label>
          </div>

          <div className="hairline-t space-y-3 pt-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <label className="field-label" htmlFor="work-pulse-mode">工作脉搏显示行</label>
                <select
                  id="work-pulse-mode"
                  value={pulse ? 'custom' : 'auto'}
                  onChange={(event) =>
                    setPulseDraft(event.target.value === 'custom' ? { categories: [], showAll: true } : null)
                  }
                  className="field"
                >
                  <option value="auto">自动选择活跃分类（最多 9 行）</option>
                  <option value="custom">自定义显示行</option>
                </select>
              </div>
              {pulse && (
                <output aria-live="polite" className="num text-ink-3">
                  显示 {pulse.categories.length + Number(pulse.showAll)} 行
                </output>
              )}
            </div>

            {pulse && (
              <div className="space-y-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-ink-2">
                  <input
                    type="checkbox"
                    checked={pulse.showAll}
                    onChange={(event) => setPulseDraft({ ...pulse, showAll: event.target.checked })}
                    className="accent-accent"
                  />
                  显示「全部」汇总行
                </label>
                {availableCategories.length > 0 && (
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="工作脉搏分类行">
                    {availableCategories.map((label) => {
                      const selected = pulse.categories.includes(label);
                      return (
                        <button
                          type="button"
                          aria-pressed={selected}
                          key={label}
                          className={'chip ' + (selected ? 'is-active' : '')}
                          onClick={() =>
                            setPulseDraft({
                              ...pulse,
                              categories: selected
                                ? pulse.categories.filter((category) => category !== label)
                                : [...pulse.categories, label],
                            })
                          }
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button type="submit" className="btn btn-sm btn-primary">
              <Save /> {saving ? '保存中…' : '保存分类与工作脉搏'}
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  );
};
