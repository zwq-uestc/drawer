import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Gauge,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AIModelConfig,
  AIProvider,
  AppSettings,
  PrivacyMode,
  ReasoningEffort,
  TokenUsageStats,
  WorkDrawer,
} from '@shared/types';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DrawerDisplaySettings } from '../components/DrawerDisplaySettings';

const PROVIDER_PRESETS: Record<
  AIProvider,
  { label: string; baseUrl: string; defaultModel: string; needKey: boolean }
> = {
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    needKey: true,
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    needKey: true,
  },
  kimi: {
    label: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    needKey: true,
  },
  qwen: {
    label: '通义千问 (Qwen)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    needKey: true,
  },
  claude: {
    label: 'Claude (Anthropic)',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-sonnet-latest',
    needKey: true,
  },
  gemini: {
    label: 'Gemini (OpenAI 兼容)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    needKey: true,
  },
  ollama: {
    label: 'Ollama（本机离线）',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    needKey: false,
  },
  custom: {
    label: '自定义 OpenAI 兼容',
    baseUrl: 'https://your-api-host/v1',
    defaultModel: 'gpt-4o-mini',
    needKey: true,
  },
};

interface Props {
  models: AIModelConfig[];
  drawers: WorkDrawer[];
  settings: AppSettings;
  onRefreshAll: () => Promise<void>;
  onSettingsUpdated: (next: AppSettings) => void;
  onNotify: (msg: string) => void;
}

export const SettingsView: React.FC<Props> = ({
  models,
  drawers,
  settings,
  onRefreshAll,
  onSettingsUpdated,
  onNotify,
}) => {
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [provider, setProvider] = useState<AIProvider>('deepseek');
  const [name, setName] = useState('DeepSeek 主力模型');
  const [baseUrl, setBaseUrl] = useState(PROVIDER_PRESETS.deepseek.baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [modelId, setModelId] = useState(PROVIDER_PRESETS.deepseek.defaultModel);
  const [embeddingModel, setEmbeddingModel] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; models?: string[] } | null>(null);
  const [pendingDeleteModel, setPendingDeleteModel] = useState<AIModelConfig | null>(null);

  const [localSettings, setLocalSettings] = useState<AppSettings>(settings);
  const [excludedDirsText, setExcludedDirsText] = useState(settings.excludedDirs.join(', '));
  const [excludedPatText, setExcludedPatText] = useState(settings.excludedPatterns.join(', '));
  const [tokenStats, setTokenStats] = useState<TokenUsageStats | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);

  const loadTokenStats = async () => {
    setUsageLoading(true);
    try {
      setTokenStats(await window.drawerApi.getTokenUsageStats());
    } finally {
      setUsageLoading(false);
    }
  };

  useEffect(() => {
    void loadTokenStats();
  }, []);

  const {
    privacyMode,
    maxFileSizeMb,
    maxSnippetChars,
    autoWatch,
    reasoningEffort,
    contextWindowTokens,
    compactThresholdTokens,
  } = settings;
  const savedExcludedDirs = settings.excludedDirs.join(', ');
  const savedExcludedPatterns = settings.excludedPatterns.join(', ');

  useEffect(() => {
    setLocalSettings((previous) => ({
      ...previous,
      privacyMode,
      maxFileSizeMb,
      maxSnippetChars,
      autoWatch,
      reasoningEffort,
      contextWindowTokens,
      compactThresholdTokens,
    }));
    setExcludedDirsText(savedExcludedDirs);
    setExcludedPatText(savedExcludedPatterns);
  }, [
    privacyMode, maxFileSizeMb, maxSnippetChars, autoWatch, reasoningEffort,
    contextWindowTokens, compactThresholdTokens, savedExcludedDirs, savedExcludedPatterns,
  ]);

  const applyPreset = (p: AIProvider) => {
    const preset = PROVIDER_PRESETS[p];
    setEditingId(undefined);
    setProvider(p);
    setName(preset.label);
    setBaseUrl(preset.baseUrl);
    setModelId(preset.defaultModel);
    setApiKey('');
    setEmbeddingModel('');
    setTestResult(null);
  };

  const loadModelToForm = (m: AIModelConfig) => {
    setEditingId(m.id);
    setProvider(m.provider);
    setName(m.name);
    setBaseUrl(m.baseUrl);
    setApiKey(m.apiKey);
    setModelId(m.modelId);
    setEmbeddingModel(m.embeddingModel);
    setTestResult(null);
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !baseUrl.trim() || !modelId.trim()) return;
    await window.drawerApi.saveModel({
      id: editingId,
      name: name.trim(),
      provider,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      modelId: modelId.trim(),
      embeddingModel: embeddingModel.trim(),
      isActive: true,
    });
    await onRefreshAll();
    onNotify(editingId ? '模型配置已更新并启用' : '已添加并启用新模型');
    setEditingId(undefined);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.drawerApi.testModelConnection({
        provider,
        baseUrl,
        apiKey,
        modelId,
      });
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  const handleSaveSettings = async () => {
    const contextWindowTokens = Math.max(
      8000,
      Math.min(2_000_000, Math.round(Number(localSettings.contextWindowTokens) || 1_000_000))
    );
    const compactThresholdTokens = Math.max(
      0,
      Math.round(Number(localSettings.compactThresholdTokens) || 0)
    );
    if (compactThresholdTokens > contextWindowTokens) {
      onNotify('自动压缩阈值不能大于上下文窗口上限');
      return;
    }
    const patch: Partial<AppSettings> = {
      privacyMode: localSettings.privacyMode,
      maxFileSizeMb: localSettings.maxFileSizeMb,
      maxSnippetChars: localSettings.maxSnippetChars,
      autoWatch: localSettings.autoWatch,
      reasoningEffort: localSettings.reasoningEffort,
      contextWindowTokens,
      compactThresholdTokens,
      excludedDirs: excludedDirsText
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      excludedPatterns: excludedPatText
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const next = await window.drawerApi.updateSettings(patch);
    onSettingsUpdated(next);
    onNotify('隐私与扫描设置已保存');
  };

  const handleExport = async () => {
    const res = await window.drawerApi.exportArchiveJson();
    if (res.ok) onNotify(`工作档案已导出至：${res.filePath}`);
  };

  const handleSeedDemo = async () => {
    const res = await window.drawerApi.seedSampleWorkspace();
    await onRefreshAll();
    onNotify(`示例工作区已就绪（${res.drawerCount} 个抽屉）`);
  };

  return (
    <div className="stage">
      <div className="stage-scroll">
        <div className="stage-inner space-y-5">
          <header className="page-head">
            <div>
              <div className="page-eyebrow">Models &amp; privacy</div>
              <h1 className="page-title">模型与设置</h1>
              <p className="page-sub">
                接入 DeepSeek、OpenAI、Kimi、通义千问、Claude、Gemini、本机 Ollama 或任意 OpenAI 兼容接口，并严格控制发往云端的数据范围。
              </p>
            </div>
          </header>

          <DrawerDisplaySettings
            drawers={drawers}
            settings={settings}
            onSettingsUpdated={onSettingsUpdated}
            onNotify={onNotify}
          />

          {/* Model Manager */}
          <section className="card space-y-4 p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink-1">
                <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
                  <Cpu className="h-4 w-4" />
                </span>
                AI 模型配置与多模型切换
              </h2>
              <span className="text-[11px] text-ink-4">API Key 仅保存在本机 SQLite 数据库中</span>
            </div>

            {/* Saved models list */}
            {models.length > 0 && (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                {models.map((m) => (
                  <div
                    key={m.id}
                    className={`flex items-center justify-between gap-2 rounded-ctl border p-3 text-[12px] transition-[border-color,background-color] duration-200 ${
                      m.isActive
                        ? 'border-accent/55 bg-accent-soft'
                        : 'border-line-soft bg-surface-2'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-ink-1">{m.name}</span>
                        {m.isActive && <span className="badge badge-positive">当前启用</span>}
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-ink-3">
                        {m.modelId} · {m.baseUrl}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {!m.isActive && (
                        <button
                          onClick={async () => {
                            await window.drawerApi.setActiveModel(m.id);
                            await onRefreshAll();
                            onNotify(`已切换当前模型为「${m.name}」`);
                          }}
                          className="btn btn-xs btn-primary"
                        >
                          启用
                        </button>
                      )}
                      <button
                        onClick={() => loadModelToForm(m)}
                        className="btn btn-xs btn-secondary"
                      >
                        编辑
                      </button>
                      <button
                        onClick={() => setPendingDeleteModel(m)}
                        className="btn btn-icon btn-xs btn-ghost text-ink-4 hover:text-danger"
                        title="删除模型"
                      >
                        <Trash2 />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Quick Provider Presets */}
            <div className="space-y-1.5">
              <div className="text-[12px] text-ink-3">快速填充常用模型预设：</div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(Object.keys(PROVIDER_PRESETS) as AIProvider[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => applyPreset(key)}
                    className={`chip ${provider === key && !editingId ? 'is-active' : ''}`}
                  >
                    {PROVIDER_PRESETS[key].label}
                  </button>
                ))}
              </div>
            </div>

            {/* Add/Edit Form */}
            <form onSubmit={handleSaveModel} className="grid grid-cols-1 gap-3 pt-1 md:grid-cols-2">
              <div>
                <label className="field-label">配置名称</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="例如：DeepSeek V3"
                  className="field"
                />
              </div>
              <div>
                <label className="field-label">Model ID *</label>
                <input
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  required
                  placeholder="deepseek-chat / gpt-4o-mini / qwen2.5:7b"
                  className="field font-mono"
                />
              </div>
              <div className="md:col-span-2">
                <label className="field-label">Base URL *</label>
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  required
                  placeholder="https://api.deepseek.com/v1"
                  className="field font-mono"
                />
              </div>
              <div>
                <label className="field-label">
                  API Key {PROVIDER_PRESETS[provider].needKey ? '*' : '（Ollama 本地可留空）'}
                </label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={PROVIDER_PRESETS[provider].needKey ? 'sk-...' : '本地模型无需填写'}
                  className="field font-mono"
                />
              </div>
              <div>
                <label className="field-label">
                  Embedding 模型（可选，留空使用本地离线向量）
                </label>
                <input
                  value={embeddingModel}
                  onChange={(e) => setEmbeddingModel(e.target.value)}
                  placeholder="text-embedding-3-small / bge-m3"
                  className="field font-mono"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1 md:col-span-2">
                <button
                  type="button"
                  onClick={handleTest}
                  disabled={testing}
                  className="btn btn-sm btn-secondary"
                >
                  {testing ? <Loader2 className="animate-spin" /> : <Zap className="text-warn" />}
                  测试连接
                </button>
                <button type="submit" className="btn btn-sm btn-primary">
                  <Plus /> {editingId ? '保存修改' : '保存并设为当前模型'}
                </button>
                {editingId && (
                  <button
                    type="button"
                    onClick={() => applyPreset(provider)}
                    className="btn btn-sm btn-ghost"
                  >
                    取消编辑
                  </button>
                )}
              </div>

              {testResult && (
                <div
                  className={`space-y-1.5 rounded-ctl border p-3 text-[12px] md:col-span-2 ${
                    testResult.ok
                      ? 'border-positive/30 bg-positive-soft text-positive'
                      : 'border-danger/30 bg-danger-soft text-danger'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-medium">
                    {testResult.ok && <CheckCircle2 className="h-4 w-4 shrink-0" />}
                    <span>{testResult.message}</span>
                  </div>
                  {testResult.models && testResult.models.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="opacity-75">可用模型（点击填入）：</span>
                      {testResult.models.slice(0, 12).map((mid) => (
                        <button
                          key={mid}
                          type="button"
                          onClick={() => setModelId(mid)}
                          className="btn btn-xs btn-secondary font-mono"
                        >
                          {mid}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </form>
          </section>

          {/* Context Window & Token Usage */}
          <section className="card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink-1">
                <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[10px] bg-warn-soft text-warn">
                  <Gauge className="h-4 w-4" />
                </span>
                上下文窗口与 Token 用量
              </h2>
              <span className="text-[11px] text-ink-4">
                按本机 SQLite 累计，只统计 AI 助手 Agent 轮次（不含压缩摘要与聚类分析）
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 text-[12px] md:grid-cols-3">
              <div>
                <label className="field-label">模型上下文窗口上限（tokens）</label>
                <input
                  type="number"
                  min={8000}
                  max={2000000}
                  step={1000}
                  value={localSettings.contextWindowTokens}
                  onChange={(e) =>
                    setLocalSettings((s) => ({
                      ...s,
                      contextWindowTokens: Number(e.target.value) || 0,
                    }))
                  }
                  className="field num"
                />
                <p className="mt-1 text-[11px] text-ink-4">DeepSeek 100 万上下文填 1000000。</p>
              </div>
              <div>
                <label className="field-label">自动压缩阈值（tokens，0 = 关闭自动压缩）</label>
                <input
                  type="number"
                  min={0}
                  max={2000000}
                  step={1000}
                  value={localSettings.compactThresholdTokens}
                  onChange={(e) =>
                    setLocalSettings((s) => ({
                      ...s,
                      compactThresholdTokens: Number(e.target.value) || 0,
                    }))
                  }
                  className="field num"
                />
                <p className="mt-1 text-[11px] text-ink-4">
                  例如 400000：下次发送前若估算上下文达到 40 万，会先压缩旧历史为结构化摘要，并保留最近约 2 万 tokens 原文。
                </p>
              </div>
              <div>
                <label className="field-label">推理强度 reasoning effort</label>
                <select
                  value={localSettings.reasoningEffort ?? 'high'}
                  onChange={(e) =>
                    setLocalSettings((s) => ({
                      ...s,
                      reasoningEffort: e.target.value as ReasoningEffort,
                    }))
                  }
                  className="field"
                >
                  <option value="off">关闭（off）</option>
                  <option value="low">低（low）</option>
                  <option value="medium">中（medium）</option>
                  <option value="high">高（high）</option>
                  <option value="max">最高（max / xhigh）</option>
                </select>
                <p className="mt-1 text-[11px] text-ink-4">
                  对 DeepSeek、Kimi、Qwen、Claude 等支持推理的模型生效；越高越慢、消耗推理 token 越多。
                </p>
              </div>
            </div>

            <div className="hairline-t space-y-3 pt-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[12.5px] font-semibold text-ink-2">Agent 累计用量</h3>
                <button
                  type="button"
                  onClick={() => void loadTokenStats()}
                  disabled={usageLoading}
                  className="btn btn-xs btn-secondary"
                >
                  <RefreshCw className={usageLoading ? 'animate-spin' : ''} /> 刷新
                </button>
              </div>
              {tokenStats ? (
                <>
                  <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-6">
                    {[
                      { label: '调用次数', value: tokenStats.calls.toLocaleString('zh-CN') },
                      { label: '输入 tokens', value: tokenStats.promptTokens.toLocaleString('zh-CN') },
                      { label: '缓存命中', value: tokenStats.cacheReadTokens.toLocaleString('zh-CN') },
                      { label: '缓存未命中', value: tokenStats.cacheMissTokens.toLocaleString('zh-CN') },
                      { label: '输出 tokens', value: tokenStats.completionTokens.toLocaleString('zh-CN') },
                      {
                        label: '缓存命中率',
                        value: `${(tokenStats.cacheHitRate * 100).toFixed(1)}%`,
                      },
                    ].map((item) => (
                      <div key={item.label} className="card-quiet px-3 py-2.5">
                        <div className="stat-label">{item.label}</div>
                        <div className="num mt-0.5 text-[15px] font-semibold text-ink-1">{item.value}</div>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-ink-4">
                    输入 = 命中 + 未命中 + 缓存写入；命中率为缓存命中 / 输入。
                    {tokenStats.cacheWriteTokens > 0
                      ? ` 另有缓存写入 ${tokenStats.cacheWriteTokens.toLocaleString('zh-CN')} tokens。`
                      : ''}
                  </p>
                </>
              ) : (
                <div className="text-[11px] text-ink-4">
                  暂无用量数据；完成一次 AI 助手对话后会在这里累计。
                </div>
              )}
            </div>
          </section>

          {/* Privacy & Scanner Controls */}
          <section className="card space-y-4 p-5">
            <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink-1">
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[10px] bg-positive-soft text-positive">
                <Shield className="h-4 w-4" />
              </span>
              隐私保护与只读扫描规则
            </h2>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
              {(
                [
                  {
                    id: 'metadata_only',
                    title: '仅发送元数据（最严隐私）',
                    desc: '绝不向云端模型发送文件正文，仅发送文件名、路径、修改时间与目录结构。',
                  },
                  {
                    id: 'snippet',
                    title: '安全摘录模式（推荐）',
                    desc: '仅按需发送受限长度的文本摘录，并自动脱敏疑似 API Key / Token / 密钥。',
                  },
                  {
                    id: 'full_excerpt',
                    title: '长摘录分析模式',
                    desc: '允许发送更长文档摘录以获得更精准的 AI 摘要与跨目录聚类效果。',
                  },
                ] as Array<{ id: PrivacyMode; title: string; desc: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLocalSettings((s) => ({ ...s, privacyMode: opt.id }))}
                  className={`rounded-ctl border p-3.5 text-left transition-[border-color,background-color] duration-200 ${
                    localSettings.privacyMode === opt.id
                      ? 'border-accent/55 bg-accent-soft'
                      : 'border-line-soft bg-surface-2 hover:border-line'
                  }`}
                >
                  <div className="text-[12.5px] font-semibold text-ink-1">{opt.title}</div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-ink-3">{opt.desc}</p>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 text-[12px] md:grid-cols-3">
              <div>
                <label className="field-label">单文件最大解析大小 (MB)</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={localSettings.maxFileSizeMb}
                  onChange={(e) => setLocalSettings((s) => ({ ...s, maxFileSizeMb: Number(e.target.value) || 25 }))}
                  className="field num"
                />
              </div>
              <div>
                <label className="field-label">发往 AI 单文件最大字符数</label>
                <input
                  type="number"
                  min={200}
                  max={8000}
                  value={localSettings.maxSnippetChars}
                  onChange={(e) => setLocalSettings((s) => ({ ...s, maxSnippetChars: Number(e.target.value) || 1200 }))}
                  className="field num"
                />
              </div>
              <div className="flex items-end pb-2">
                <label className="inline-flex cursor-pointer items-center gap-2.5">
                  <input
                    type="checkbox"
                    checked={localSettings.autoWatch}
                    onChange={(e) => setLocalSettings((s) => ({ ...s, autoWatch: e.target.checked }))}
                    className="sr-only"
                  />
                  <span
                    className={`switch ${localSettings.autoWatch ? 'is-on' : ''}`}
                    aria-hidden="true"
                  />
                  <span>开启授权目录实时文件变更监听</span>
                </label>
              </div>
            </div>

            <div className="space-y-3 text-[12px]">
              <div>
                <label className="field-label">扫描自动排除目录（系统与构建目录）</label>
                <textarea
                  rows={2}
                  value={excludedDirsText}
                  onChange={(e) => setExcludedDirsText(e.target.value)}
                  className="field font-mono"
                />
              </div>
              <div>
                <label className="field-label">
                  密钥与敏感文件屏蔽规则（永不读取正文、永不上传）
                </label>
                <textarea
                  rows={2}
                  value={excludedPatText}
                  onChange={(e) => setExcludedPatText(e.target.value)}
                  className="field font-mono"
                />
              </div>
            </div>

            <div className="hairline-t flex flex-wrap items-center justify-between gap-2 pt-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExport}
                  className="btn btn-sm btn-secondary"
                >
                  <Download /> 导出档案 JSON 备份
                </button>
                <button
                  type="button"
                  onClick={handleSeedDemo}
                  className="btn btn-sm btn-secondary"
                >
                  <RefreshCw /> 生成示例工作区
                </button>
              </div>
              <button
                type="button"
                onClick={handleSaveSettings}
                className="btn btn-sm btn-primary"
              >
                <Save /> 保存设置
              </button>
            </div>
          </section>

          <ConfirmDialog
            open={Boolean(pendingDeleteModel)}
            title="确认删除该 AI 模型配置？"
            description={`删除「${pendingDeleteModel?.name ?? ''}」后，其 Base URL 与 API Key 配置将从本机移除。`}
            detail={pendingDeleteModel ? `${pendingDeleteModel.modelId} · ${pendingDeleteModel.baseUrl}` : undefined}
            confirmLabel="确认删除"
            danger
            onCancel={() => setPendingDeleteModel(null)}
            onConfirm={async () => {
              const target = pendingDeleteModel;
              setPendingDeleteModel(null);
              if (!target) return;
              await window.drawerApi.deleteModel(target.id);
              await onRefreshAll();
              onNotify('已删除该模型配置');
            }}
          />
        </div>
      </div>
    </div>
  );
};
