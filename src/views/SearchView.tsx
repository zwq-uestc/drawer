import React, { useEffect, useState } from 'react';
import {
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Loader2,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import type { HybridSearchResult, WorkDrawer } from '@shared/types';
import { FileTypeIcon, formatBytes } from '../components/FilePreviewModal';
import { SimpleMarkdown } from '../components/SimpleMarkdown';
import { Segmented } from '../components/ui/Segmented';
import type { SegOption } from '../components/ui/Segmented';

type SearchMode = 'hybrid' | 'keyword' | 'semantic' | 'ai';

const MODE_OPTIONS: Array<{ id: SearchMode; label: string; desc: string }> = [
  { id: 'hybrid', label: '混合检索', desc: 'SQLite FTS5 全文 + 语义向量' },
  { id: 'keyword', label: '关键词全文', desc: '精确匹配文件名、路径与内容' },
  { id: 'semantic', label: '语义向量', desc: '按内容语义相似度召回' },
  { id: 'ai', label: 'AI 自然语言搜索', desc: '忘记文件名也能按描述找到' },
];

const MODE_SEG: SegOption<SearchMode>[] = MODE_OPTIONS.map((o) => ({
  id: o.id,
  label: o.label,
  icon: o.id === 'ai' ? <Sparkles /> : undefined,
}));

interface Props {
  drawers: WorkDrawer[];
  onOpenDrawer: (id: number) => void;
  onRefreshAll: () => Promise<void>;
  onPreview: (filePath: string) => void;
  onNotify: (msg: string) => void;
  /** Query handed over by the command palette. */
  pendingQuery?: string | null;
  onConsumePendingQuery?: () => void;
}

export const SearchView: React.FC<Props> = ({
  drawers,
  onOpenDrawer,
  onRefreshAll,
  onPreview,
  onNotify,
  pendingQuery,
  onConsumePendingQuery,
}) => {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<SearchMode>('hybrid');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<HybridSearchResult | null>(null);
  const [assignDrawerId, setAssignDrawerId] = useState<number>(drawers[0]?.id ?? 0);

  const runSearch = async (customQuery?: string, customMode?: SearchMode) => {
    const q = (customQuery ?? query).trim();
    const m = customMode ?? mode;
    if (!q) return;
    setLoading(true);
    try {
      const res = await window.drawerApi.search(q, m);
      setResult(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!pendingQuery) return;
    const q = pendingQuery;
    onConsumePendingQuery?.();
    setQuery(q);
    void runSearch(q, mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingQuery]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch();
  };

  const handleAddToDrawer = async (filePath: string, displayName: string) => {
    const targetId = assignDrawerId || drawers[0]?.id;
    if (!targetId) {
      onNotify('请先在「工作抽屉」中创建一个抽屉');
      return;
    }
    await window.drawerApi.addItemsToDrawer(targetId, [{ filePath, displayName, itemType: 'file' }]);
    await onRefreshAll();
    const dName = drawers.find((d) => d.id === targetId)?.name ?? '';
    onNotify(`已将「${displayName}」关联到「${dName}」`);
  };

  return (
    <div className="stage">
      <div className="stage-scroll">
        <div className="stage-inner">
          {/* ---------------- hero ---------------- */}
          <header className="page-head">
            <div>
              <div className="page-eyebrow">Search everything</div>
              <h1 className="page-title">智能搜索</h1>
              <p className="page-sub">
                同时检索工作抽屉、文件名、正文和路径。混合全文索引、语义向量与 AI 自然语言理解，让记不清名字的资料也能被找到。
              </p>
            </div>
          </header>

          {/* ---------------- floating liquid-glass command bar ---------------- */}
          <form onSubmit={handleSubmit} className="cmd glass mt-6">
            <Search className="h-4 w-4 flex-none text-ink-4" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                mode === 'ai'
                  ? '用自然语言描述你在找什么，例如：之前给星辰科技写的报价单和合同在哪'
                  : '输入文件名、正文内容、项目关键词或路径片段…'
              }
              aria-label="搜索全部工作资料"
            />
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="btn btn-sm btn-primary"
            >
              {loading ? (
                <Loader2 className="animate-spin" />
              ) : mode === 'ai' ? (
                <Sparkles />
              ) : (
                <Search />
              )}
              {loading ? '检索中…' : '搜索'}
            </button>
          </form>

          {/* ---------------- mode switch + quick archive target ---------------- */}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Segmented
              options={MODE_SEG}
              value={mode}
              ariaLabel="检索方式"
              onChange={(id) => {
                setMode(id);
                if (query.trim()) void runSearch(query, id);
              }}
            />

            {drawers.length > 0 && (
              <label className="flex flex-none items-center gap-2 text-[12px] text-ink-3">
                <span>快速归档到</span>
                <select
                  value={assignDrawerId || drawers[0].id}
                  onChange={(e) => setAssignDrawerId(Number(e.target.value))}
                  aria-label="选择快速归档目标抽屉"
                  className="field h-8 w-auto min-w-[168px] text-[12px]"
                >
                  {drawers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {!result && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-ink-4">
              <span>试试看</span>
              {['报价单', '年度汇报', '官网需求', 'automation', '合同'].map((kw) => (
                <button
                  type="button"
                  key={kw}
                  onClick={() => {
                    setQuery(kw);
                    void runSearch(kw, mode);
                  }}
                  className="chip"
                >
                  {kw}
                </button>
              ))}
            </div>
          )}

          {/* ---------------- blank state ---------------- */}
          {!result && (
            <div className="empty mt-6">
              <span className="flex h-11 w-11 items-center justify-center rounded-[14px] bg-accent-soft text-accent">
                <Search className="h-5 w-5" />
              </span>
              <strong>从全部工作里开始搜索</strong>
              <span>搜索会同时查看本地索引、向量语义和抽屉关联，不会移动或修改你的任何文件。</span>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                <span className="badge badge-neutral">
                  <span className="font-semibold text-ink-2">FTS5</span> 全文索引
                </span>
                <span className="badge badge-neutral">
                  <span className="font-semibold text-ink-2">Vector</span> 语义召回
                </span>
                <span className="badge badge-neutral">
                  <span className="font-semibold text-ink-2">AI</span> 意图理解
                </span>
              </div>
            </div>
          )}

          {/* ---------------- results ---------------- */}
          {result && (
            <div className="mt-6 space-y-5">
              {/* AI Summary Box */}
              {result.aiSummary && (
                <div className="space-y-2 rounded-card border border-accent/30 bg-accent-soft p-4">
                  <div className="flex items-center gap-2 text-[12px] font-semibold text-accent">
                    <Sparkles className="h-4 w-4" /> AI 智能搜索结论
                    {result.aiExpandedTerms && result.aiExpandedTerms.length > 0 && (
                      <span className="text-[11px] font-normal text-ink-3">
                        · 扩展词：{result.aiExpandedTerms.join(' / ')}
                      </span>
                    )}
                  </div>
                  <SimpleMarkdown content={result.aiSummary} className="md text-[12.5px] text-ink-2" />
                </div>
              )}

              {/* Meta line */}
              <div className="flex items-center justify-between text-[12px] text-ink-3">
                <span>
                  找到 <strong className="num font-semibold text-ink-1">{result.drawers.length}</strong> 个相关工作抽屉，
                  <strong className="num font-semibold text-ink-1">{result.files.length}</strong> 个匹配文件
                </span>
                <span className="num font-mono text-ink-4">耗时 {result.tookMs} ms</span>
              </div>

              {/* Matched Drawers */}
              {result.drawers.length > 0 && (
                <div className="space-y-2">
                  <h2 className="text-[12.5px] font-semibold text-ink-2">匹配的工作抽屉</h2>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                    {result.drawers.map((d) => (
                      <button
                        key={d.id}
                        onClick={() => onOpenDrawer(d.id)}
                        className="card card-lift p-3.5 text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13.5px] font-semibold text-ink-1">{d.name}</span>
                          <span className="badge badge-neutral flex-none">{d.category}</span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[12px] text-ink-3">
                          {d.description || d.summary}
                        </p>
                        <div className="num mt-1.5 text-[11px] text-ink-4">
                          {d.itemCount} 个关联项 · {d.dateLabel}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Matched Files */}
              <div className="space-y-2">
                <h2 className="text-[12.5px] font-semibold text-ink-2">匹配的本地文件</h2>
                {result.files.length === 0 ? (
                  <div className="empty">
                    <span>没有匹配的文件，请尝试更换关键词或切换到「AI 自然语言搜索」。</span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {result.files.map((hit) => (
                      <div key={hit.file.id} className="card p-3.5">
                        <div className="flex items-start gap-3">
                          <FileTypeIcon type={hit.file.fileType} className="mt-0.5 h-4 w-4 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                onClick={() => onPreview(hit.file.path)}
                                className="truncate text-left text-[13.5px] font-semibold text-ink-1 hover:text-accent"
                              >
                                {hit.file.name}
                              </button>
                              {hit.drawerNames.map((dn, idx) => (
                                <button
                                  key={hit.drawerIds[idx]}
                                  onClick={() => onOpenDrawer(hit.drawerIds[idx])}
                                  className="badge badge-accent"
                                >
                                  抽屉：{dn}
                                </button>
                              ))}
                              <span className="num ml-auto font-mono text-[11px] text-ink-4">
                                相关度 {Math.min(99, Math.round(hit.score * 60))}%
                              </span>
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11px] text-ink-4">
                              {hit.file.path}
                            </div>
                            {hit.snippet && hit.snippet !== hit.file.path && (
                              <p className="mt-1.5 line-clamp-2 rounded-ctl bg-surface-2 px-2.5 py-1.5 text-[12px] text-ink-2">
                                {hit.snippet}
                              </p>
                            )}
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                              <span className="num text-[11px] text-ink-4">
                                {formatBytes(hit.file.size)} · 更新于{' '}
                                {new Date(hit.file.mtime).toLocaleDateString('zh-CN')}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => onPreview(hit.file.path)}
                                  className="btn btn-xs btn-secondary"
                                >
                                  <Eye /> 预览
                                </button>
                                <button
                                  onClick={async () => {
                                    const r = await window.drawerApi.openFile(hit.file.path);
                                    if (!r.ok) onNotify(r.error || '打开失败');
                                  }}
                                  className="btn btn-xs btn-secondary"
                                >
                                  <ExternalLink /> 打开
                                </button>
                                <button
                                  onClick={async () => {
                                    const r = await window.drawerApi.showInFolder(hit.file.path);
                                    if (!r.ok) onNotify(r.error || '定位失败');
                                  }}
                                  className="btn btn-xs btn-secondary"
                                >
                                  <FolderOpen /> 定位
                                </button>
                                <button
                                  onClick={async () => {
                                    await window.drawerApi.copyPath(hit.file.path);
                                    onNotify('已复制完整路径');
                                  }}
                                  className="btn btn-icon btn-xs btn-secondary"
                                  title="复制路径"
                                >
                                  <Copy />
                                </button>
                                {drawers.length > 0 && (
                                  <button
                                    onClick={() => handleAddToDrawer(hit.file.path, hit.file.name)}
                                    className="btn btn-xs btn-primary"
                                  >
                                    <Plus /> 收入抽屉
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
