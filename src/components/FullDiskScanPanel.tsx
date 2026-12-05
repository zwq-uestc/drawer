import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  Folder,
  HardDrive,
  Loader2,
  Radar,
  Settings,
  Sparkles,
  Square,
} from 'lucide-react';
import type {
  AIModelConfig,
  DiscoverySuggestion,
  DriveInfo,
  FullDiskAnalysisResult,
  ScanProgressEvent,
  StorageFootprint,
} from '@shared/types';
import { SimpleMarkdown } from './SimpleMarkdown';

function formatGb(bytes: number): string {
  if (!bytes) return '0 GB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1024) return `${(gb / 1024).toFixed(1)} TB`;
  return `${gb.toFixed(0)} GB`;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 0–1 share of the drive that is already in use (display only). */
function usedRatio(d: DriveInfo): number {
  if (!d.totalBytes) return 0;
  const used = (d.totalBytes - d.freeBytes) / d.totalBytes;
  if (Number.isNaN(used)) return 0;
  return Math.min(1, Math.max(0, used));
}

interface Props {
  compact?: boolean;
  activeModel: AIModelConfig | null;
  scanProgress: ScanProgressEvent | null;
  onRefreshAll: () => Promise<void>;
  onStartAiInventoryInAssistant?: (rescanDrives?: string[]) => void;
  onGoSettings?: () => void;
  onPreview: (filePath: string) => void;
  onNotify: (msg: string) => void;
}

export const FullDiskScanPanel: React.FC<Props> = ({
  compact = false,
  activeModel,
  scanProgress,
  onRefreshAll,
  onStartAiInventoryInAssistant,
  onGoSettings,
  onPreview,
  onNotify,
}) => {
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [selectedDrives, setSelectedDrives] = useState<string[]>([]);
  const [footprint, setFootprint] = useState<StorageFootprint | null>(null);
  const [scanning, setScanning] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<FullDiskAnalysisResult | null>(null);
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);

  const loadMeta = async () => {
    const [dList, fp] = await Promise.all([
      window.drawerApi.listDrives(),
      window.drawerApi.getFootprint(),
    ]);
    setDrives(dList);
    setSelectedDrives((prev) => (prev.length > 0 ? prev : dList.map((d) => d.path)));
    setFootprint(fp);
  };

  useEffect(() => {
    void loadMeta();
  }, []);

  const toggleDrive = (p: string) => {
    setSelectedDrives((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]
    );
  };

  const handleFullScanAndAnalyze = async () => {
    if (selectedDrives.length === 0) {
      onNotify('请至少勾选一个磁盘分区');
      return;
    }
    if (onStartAiInventoryInAssistant) {
      onNotify('已启动全盘扫描，正在跳转 AI 助手实时扫描并分析项目…');
      onStartAiInventoryInAssistant(selectedDrives);
      return;
    }
    setScanning(true);
    setAnalysis(null);
    try {
      const res = await window.drawerApi.startFullDiskScan({ drives: selectedDrives });
      setFootprint(res.footprint);
      await onRefreshAll();

      if (res.cancelled) {
        onNotify(`已停止全盘扫描，已记录 ${res.candidateCount} 个候选项目`);
      }

      if (res.candidateCount > 0) {
        setScanning(false);
        setAnalyzing(true);
        const aiRes = await window.drawerApi.analyzeFullDiskWithAi();
        setAnalysis(aiRes);
        setFootprint(aiRes.footprint);
        setPickedIds(new Set(aiRes.suggestions.slice(0, 12).map((s) => s.id)));
        onNotify(
          aiRes.usedAi
            ? `AI 已完成全盘项目盘点，整理出 ${aiRes.suggestions.length} 个推荐抽屉`
            : `全盘扫描完成，本地发现 ${aiRes.suggestions.length} 个候选项目`
        );
      } else {
        onNotify('扫描完成，未在所选分区发现明显的项目目录');
      }
    } finally {
      setScanning(false);
      setAnalyzing(false);
    }
  };

  const handleAnalyzeOnly = async () => {
    if (onStartAiInventoryInAssistant) {
      onStartAiInventoryInAssistant();
      return;
    }
    setAnalyzing(true);
    try {
      const aiRes = await window.drawerApi.analyzeFullDiskWithAi();
      setAnalysis(aiRes);
      setFootprint(aiRes.footprint);
      setPickedIds(new Set(aiRes.suggestions.slice(0, 12).map((s) => s.id)));
      onNotify(aiRes.usedAi ? 'AI 全盘项目分析已更新' : '已生成本地候选项目清单');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAcceptSingle = async (s: DiscoverySuggestion) => {
    const created = await window.drawerApi.acceptDiscoverySuggestion(s);
    setAnalysis((prev) =>
      prev ? { ...prev, suggestions: prev.suggestions.filter((x) => x.id !== s.id) } : prev
    );
    setPickedIds((prev) => {
      const next = new Set(prev);
      next.delete(s.id);
      return next;
    });
    await onRefreshAll();
    onNotify(`已收入虚拟抽屉「${created.name}」`);
  };

  const handleBatchImport = async () => {
    if (!analysis || pickedIds.size === 0) return;
    setImporting(true);
    try {
      const targets = analysis.suggestions.filter((s) => pickedIds.has(s.id));
      for (const s of targets) {
        await window.drawerApi.acceptDiscoverySuggestion(s);
      }
      setAnalysis((prev) =>
        prev ? { ...prev, suggestions: prev.suggestions.filter((s) => !pickedIds.has(s.id)) } : prev
      );
      setPickedIds(new Set());
      await onRefreshAll();
      onNotify(`已批量建立 ${targets.length} 个虚拟工作抽屉（原文件均未移动）`);
    } finally {
      setImporting(false);
    }
  };

  const handleCompact = async () => {
    const fp = await window.drawerApi.compactDatabase();
    setFootprint(fp);
    onNotify(`数据库已压缩整理，当前仅占用 ${formatMb(fp.dbSizeBytes)}`);
  };

  const isBusy = scanning || analyzing;

  return (
    <section className="card space-y-4 p-5">
      {/* ---------------- header ---------------- */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
              <Radar className="h-4 w-4" />
            </span>
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-ink-1">
              {compact ? '全盘极速扫描与 AI 项目盘点' : '第一次使用 · 全盘扫描并让 AI 盘点本机现有项目'}
            </h2>
            <span className="badge badge-positive">极低内存 / 轻量存储</span>
          </div>
          <p className="mt-1.5 max-w-[70ch] text-[12px] leading-relaxed text-ink-3">
            仅流式扫描目录结构与工作文件元数据，自动跳过系统目录、缓存、游戏与依赖包，识别到代码仓库边界后立即停止深挖，不解析大文件正文、不移动原文件。
          </p>
        </div>

        {/* live footprint pill */}
        {footprint && (
          <div className="card-quiet flex flex-none items-center gap-2 rounded-full px-3 py-1.5 text-[11px] text-ink-3">
            <span className="num inline-flex items-center gap-1" title="本地 SQLite 档案库磁盘占用">
              <Database className="h-3 w-3 text-accent" />
              库占用 {formatMb(footprint.dbSizeBytes)}
            </span>
            <span className="text-ink-4">·</span>
            <span className="num inline-flex items-center gap-1" title="当前进程常驻内存">
              <Cpu className="h-3 w-3 text-positive" />
              内存 {Math.round(footprint.memoryRssBytes / (1024 * 1024))} MB
            </span>
            {compact && (
              <button
                type="button"
                onClick={handleCompact}
                className="btn btn-xs btn-ghost ml-1"
                title="清理废弃索引并压缩 SQLite 文件体积"
              >
                压缩
              </button>
            )}
          </div>
        )}
      </div>

      {/* ---------------- drive picker ---------------- */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {drives.map((d) => {
          const checked = selectedDrives.includes(d.path);
          return (
            <label
              key={d.path}
              className={`flex cursor-pointer items-start gap-2.5 rounded-card border px-3 py-2.5 text-[12px] transition-colors duration-200 ${
                checked
                  ? 'border-accent/45 bg-accent-soft/45'
                  : 'border-line-soft bg-surface-2 hover:border-line'
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                disabled={isBusy}
                onChange={() => toggleDrive(d.path)}
                className="mt-0.5 accent-accent"
              />
              <HardDrive
                className={`mt-0.5 h-4 w-4 shrink-0 ${checked ? 'text-accent' : 'text-ink-4'}`}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-ink-1">{d.label}</div>
                <div className="num mt-0.5 text-[11px] text-ink-4">
                  可用 {formatGb(d.freeBytes)} / 共 {formatGb(d.totalBytes)}
                  {d.isSystemDrive ? ' · 全盘扫描（含用户与 Agent 项目）' : ''}
                </div>
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full w-full origin-left rounded-full bg-accent transition-transform duration-520 ease-out"
                    style={{ transform: `scaleX(${usedRatio(d)})` }}
                  />
                </div>
              </div>
            </label>
          );
        })}
      </div>

      {/* ---------------- actions ---------------- */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {!scanning ? (
            <button
              type="button"
              onClick={handleFullScanAndAnalyze}
              disabled={analyzing || selectedDrives.length === 0}
              className="btn btn-primary"
            >
              {analyzing ? <Loader2 className="animate-spin" /> : <Sparkles />}
              {analyzing ? 'AI 正在盘点本机项目…' : '一键全盘扫描并由 AI 分析现有项目'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => window.drawerApi.cancelScan()}
              className="btn btn-danger"
            >
              <Square className="fill-current" /> 停止扫描
            </button>
          )}

          {footprint && footprint.candidateCount > 0 && !isBusy && (
            <button type="button" onClick={handleAnalyzeOnly} className="btn btn-secondary">
              <Sparkles className="text-accent" />
              仅用 AI 重新盘点已扫到的 {footprint.candidateCount} 个项目
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[12px]">
          {activeModel ? (
            <span className="text-positive">
              当前 AI：{activeModel.name}（{activeModel.modelId}）
            </span>
          ) : (
            onGoSettings && (
              <button type="button" onClick={onGoSettings} className="btn btn-xs btn-ghost text-warn">
                <Settings /> 未配置 API Key（先配置可开启 AI 语义归类）
              </button>
            )
          )}
        </div>
      </div>

      {/* ---------------- live scan progress ---------------- */}
      {(scanning || analyzing) && (
        <div className="card-quiet space-y-1.5 p-3.5 text-[12px]">
          <div className="flex items-start justify-between gap-2">
            <span className="flex items-start gap-2 font-medium text-ink-1">
              <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-warn" />
              {analyzing
                ? '正在将精简项目目录清单发送给 AI 进行项目归类与总览分析（仅几 KB 摘要）…'
                : `正在流式扫描磁盘 · 已查 ${scanProgress?.scannedDirs ?? 0} 个目录 · 发现 ${
                    scanProgress?.candidateCount ?? 0
                  } 个候选项目`}
            </span>
            {scanProgress?.memoryMb != null && !analyzing && (
              <span className="num shrink-0 font-mono text-[11px] text-ink-3">
                内存 {scanProgress.memoryMb} MB
              </span>
            )}
          </div>
          {!analyzing && scanProgress?.currentFile && (
            <div className="truncate font-mono text-[11px] text-ink-4">{scanProgress.currentFile}</div>
          )}
          <div className="h-1 w-full overflow-hidden rounded-full bg-surface-3">
            <div className="h-full w-full origin-left rounded-full bg-warn animate-breathe" />
          </div>
        </div>
      )}

      {/* ---------------- AI full-PC project inventory ---------------- */}
      {analysis && (
        <div className="hairline-t space-y-3 pt-4">
          <div className="card-quiet space-y-1.5 border-positive/25 bg-positive-soft/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-positive">
                <Sparkles className="h-3.5 w-3.5" />
                {analysis.usedAi ? 'AI 本机现有项目盘点总览' : '本机全盘扫描项目盘点总览'}
              </div>
              <span className="num text-[11px] text-ink-3">
                候选项目 {analysis.candidateCount} 个 · 数据库 {formatMb(analysis.footprint.dbSizeBytes)}
              </span>
            </div>
            <SimpleMarkdown content={analysis.summary} className="md text-ink-2" />
          </div>

          {analysis.suggestions.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12.5px] font-semibold text-ink-1">
                  识别出的现有项目 / 工作建议（{analysis.suggestions.length} 项）
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setPickedIds(
                        pickedIds.size === analysis.suggestions.length
                          ? new Set()
                          : new Set(analysis.suggestions.map((s) => s.id))
                      )
                    }
                    className="btn btn-xs btn-ghost"
                  >
                    {pickedIds.size === analysis.suggestions.length ? '取消全选' : '全选'}
                  </button>
                  <button
                    type="button"
                    onClick={handleBatchImport}
                    disabled={importing || pickedIds.size === 0}
                    className="btn btn-sm btn-primary"
                  >
                    <CheckCircle2 />
                    {importing ? '导入中…' : `一键收入选中项 (${pickedIds.size})`}
                  </button>
                </div>
              </div>

              <div className="grid max-h-[380px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 lg:grid-cols-2">
                {analysis.suggestions.map((s) => {
                  const isPicked = pickedIds.has(s.id);
                  return (
                    <div
                      key={s.id}
                      className={`rounded-card border p-3 text-[12px] transition-colors duration-200 ${
                        isPicked
                          ? 'border-accent/45 bg-accent-soft/40'
                          : 'border-line-soft bg-surface-2'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={isPicked}
                          onChange={(e) =>
                            setPickedIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(s.id);
                              else next.delete(s.id);
                              return next;
                            })
                          }
                          className="mt-0.5 accent-accent"
                          aria-label={`选择 ${s.name}`}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-semibold text-ink-1">
                              {s.name}
                            </span>
                            <span className="badge badge-neutral">{s.category}</span>
                            <span className="text-[10.5px] text-ink-4">{s.dateLabel}</span>
                          </div>
                          {s.description && (
                            <p className="mt-0.5 line-clamp-2 text-ink-3">{s.description}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAcceptSingle(s)}
                          className="btn btn-xs btn-secondary shrink-0"
                        >
                          收入
                        </button>
                      </div>
                      <div className="mt-1.5 space-y-0.5 pl-5">
                        {s.items.slice(0, 3).map((it) => (
                          <button
                            key={it.filePath}
                            type="button"
                            onClick={() => onPreview(it.filePath)}
                            className="flex w-full items-center gap-1.5 text-left font-mono text-[10.5px] text-ink-4 transition-colors duration-200 hover:text-accent"
                          >
                            {it.itemType === 'folder' ? (
                              <Folder className="h-3 w-3 shrink-0" />
                            ) : (
                              <FileText className="h-3 w-3 shrink-0" />
                            )}
                            <span className="truncate">{it.filePath}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
