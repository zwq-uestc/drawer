import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  FileText,
  MessageSquarePlus,
  Search,
  Sparkles,
  Bot,
} from 'lucide-react';
import type { AIModelConfig, SearchHit, WorkDrawer } from '@shared/types';
import type { IslandItem } from './GlassIsland';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  navItems: IslandItem[];
  drawers: WorkDrawer[];
  models: AIModelConfig[];
  activeModelId: number | null;
  onNavigate: (key: string) => void;
  onOpenDrawer: (id: number) => void;
  onSwitchModel: (id: number) => void;
  onNewChat: () => void;
  onAskAi: (prompt: string) => void;
  onSearch: (query: string) => void;
  onPreview: (filePath: string) => void;
}

interface PaletteEntry {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

/**
 * Centred liquid-glass command palette (Ctrl/⌘ + K).
 * One keystroke away from every drawer, view, model, file and AI prompt.
 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  navItems,
  drawers,
  models,
  activeModelId,
  onNavigate,
  onOpenDrawer,
  onSwitchModel,
  onNewChat,
  onAskAi,
  onSearch,
  onPreview,
}) => {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    setHits([]);
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, [open]);

  // Debounced local file lookup — only for real queries.
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      void window.drawerApi
        .search(q, 'keyword')
        .then((res) => {
          if (!cancelled) setHits(res.files.slice(0, 6));
        })
        .catch(() => {
          if (!cancelled) setHits([]);
        });
    }, 240);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query, open]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const close = (fn: () => void) => () => {
      onClose();
      fn();
    };
    const list: PaletteEntry[] = [];

    if (!q) {
      list.push({
        id: 'new-chat',
        group: '快捷动作',
        label: '新建 AI 对话',
        hint: 'AI 助手',
        icon: <MessageSquarePlus />,
        run: close(onNewChat),
      });
      for (const item of navItems) {
        list.push({
          id: `nav-${item.key}`,
          group: '前往',
          label: item.label,
          icon: item.icon,
          run: close(() => onNavigate(item.key)),
        });
      }
      for (const d of drawers.slice(0, 6)) {
        list.push({
          id: `drawer-${d.id}`,
          group: '工作抽屉',
          label: d.name,
          hint: d.category,
          icon: <ArrowUpRight />,
          run: close(() => onOpenDrawer(d.id)),
        });
      }
      return list;
    }

    for (const item of navItems) {
      if (item.label.toLowerCase().includes(q)) {
        list.push({
          id: `nav-${item.key}`,
          group: '前往',
          label: item.label,
          icon: item.icon,
          run: close(() => onNavigate(item.key)),
        });
      }
    }
    for (const d of drawers) {
      const hay = `${d.name} ${d.category} ${d.tags.join(' ')}`.toLowerCase();
      if (hay.includes(q)) {
        list.push({
          id: `drawer-${d.id}`,
          group: '工作抽屉',
          label: d.name,
          hint: `${d.category} · ${d.itemCount} 项`,
          icon: <ArrowUpRight />,
          run: close(() => onOpenDrawer(d.id)),
        });
      }
      if (list.length > 14) break;
    }
    for (const m of models) {
      if (`${m.name} ${m.modelId}`.toLowerCase().includes(q)) {
        list.push({
          id: `model-${m.id}`,
          group: '切换模型',
          label: m.name,
          hint: m.id === activeModelId ? '当前使用' : m.modelId,
          icon: <Bot />,
          run: close(() => onSwitchModel(m.id)),
        });
      }
    }
    for (const hit of hits) {
      list.push({
        id: `file-${hit.file.id}`,
        group: '本地文件',
        label: hit.file.name,
        hint: hit.file.dirPath,
        icon: <FileText />,
        run: close(() => onPreview(hit.file.path)),
      });
    }
    list.push({
      id: 'ask-ai',
      group: '交给 AI',
      label: `向 AI 助手提问：${query.trim()}`,
      icon: <Sparkles />,
      run: close(() => onAskAi(query.trim())),
    });
    list.push({
      id: 'search-all',
      group: '交给 AI',
      label: `在全局检索中查找：${query.trim()}`,
      icon: <Search />,
      run: close(() => onSearch(query.trim())),
    });
    return list;
  }, [
    query,
    navItems,
    drawers,
    models,
    hits,
    activeModelId,
    onClose,
    onNavigate,
    onOpenDrawer,
    onSwitchModel,
    onAskAi,
    onSearch,
    onPreview,
    onNewChat,
  ]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>('.palette-item.is-active');
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  if (!open) return null;

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((prev) => (entries.length ? (prev + 1) % entries.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((prev) => (entries.length ? (prev - 1 + entries.length) % entries.length : 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      entries[active]?.run();
    }
  };

  let lastGroup = '';

  return createPortal(
    <div
      className="scrim flex items-start justify-center px-4 pt-[14vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette glass" onKeyDown={handleKey}>
        <div className="palette-head hairline-b">
          <Search />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索抽屉、文件、视图、模型，或直接向 AI 提问…"
            aria-label="指挥台搜索"
          />
          <span className="kbd">Esc</span>
        </div>

        <div ref={listRef} className="palette-list">
          {entries.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12.5px] text-ink-4">
              没有匹配项，换个关键词试试。
            </div>
          ) : (
            entries.map((entry, i) => {
              const showGroup = entry.group !== lastGroup;
              lastGroup = entry.group;
              return (
                <React.Fragment key={entry.id}>
                  {showGroup && <div className="palette-group">{entry.group}</div>}
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={entry.run}
                    className={`palette-item ${i === active ? 'is-active' : ''}`}
                  >
                    {entry.icon}
                    <span>{entry.label}</span>
                    {entry.hint && <small className="num">{entry.hint}</small>}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="palette-foot hairline-t">
          <span className="kbd">↑</span>
          <span className="kbd">↓</span>
          <span>选择</span>
          <span className="kbd">Enter</span>
          <span>执行</span>
          <span className="ml-auto">Ctrl + K 随时唤起</span>
        </div>
      </div>
    </div>,
    document.body
  );
};
