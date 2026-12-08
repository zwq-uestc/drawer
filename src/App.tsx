import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  Compass,
  Command,
  HardDrive,
  MessagesSquare,
  Network,
  Search,
  Settings,
  Sparkles,
} from 'lucide-react';
import type {
  AIModelConfig,
  AgentLiveState,
  AppSettings,
  DashboardStats,
  ScanProgressEvent,
  WorkDrawer,
} from '@shared/types';
import { FilePreviewModal } from './components/FilePreviewModal';
import { CommandPalette } from './components/ui/CommandPalette';
import { GlassIsland } from './components/ui/GlassIsland';
import type { IslandItem } from './components/ui/GlassIsland';
import { LampLight, LampToggle } from './components/ui/Lamp';
import { Wick } from './components/ui/Wick';
import { AgentView } from './views/AgentView';
import { AssistantView } from './views/AssistantView';
import { CleanupView } from './views/CleanupView';
import { DiscoveryView } from './views/DiscoveryView';
import { DrawersView } from './views/DrawersView';
import { GraphView } from './views/GraphView';
import { SearchView } from './views/SearchView';
import { SettingsView } from './views/SettingsView';

type NavKey =
  | 'drawers'
  | 'discovery'
  | 'agents'
  | 'cleanup'
  | 'search'
  | 'graph'
  | 'assistant'
  | 'settings';

const DEFAULT_STATS: DashboardStats = {
  drawerCount: 0,
  associatedFileCount: 0,
  indexedFileCount: 0,
  unarchivedCount: 0,
  unarchivedWorkCount: 0,
  unarchivedNoiseCount: 0,
  noDrawerCount: 0,
  rootCount: 0,
  indexStatus: 'idle',
  lastScannedAt: null,
};

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  privacyMode: 'snippet',
  agentPermissionMode: 'auto_safe',
  maxSnippetChars: 1200,
  maxFileSizeMb: 25,
  excludedDirs: [],
  excludedPatterns: [],
  autoWatch: true,
  categories: ['软件开发', '办公文档', '商业项目', '设计创意', '个人研究'],
  contextWindowTokens: 1_000_000,
  compactThresholdTokens: 400_000,
  reasoningEffort: 'high',
};

const MemoDrawersView = React.memo(DrawersView);
const MemoDiscoveryView = React.memo(DiscoveryView);
const MemoAgentView = React.memo(AgentView);
const MemoCleanupView = React.memo(CleanupView);
const MemoSearchView = React.memo(SearchView);
const MemoGraphView = React.memo(GraphView);
const MemoAssistantView = React.memo(AssistantView);
const MemoSettingsView = React.memo(SettingsView);

export default function App() {
  const [nav, setNav] = useState<NavKey>('drawers');
  const [visitedTabs, setVisitedTabs] = useState<Set<NavKey>>(() => new Set<NavKey>(['drawers']));
  const [drawers, setDrawers] = useState<WorkDrawer[]>([]);

  const switchNav = useCallback((next: NavKey) => {
    setNav(next);
    setVisitedTabs((prev) => {
      if (prev.has(next)) return prev;
      const copy = new Set(prev);
      copy.add(next);
      return copy;
    });
  }, []);
  const [stats, setStats] = useState<DashboardStats>(DEFAULT_STATS);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [models, setModels] = useState<AIModelConfig[]>([]);
  const [selectedDrawerId, setSelectedDrawerId] = useState<number | null>(null);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<ScanProgressEvent | null>(null);
  const [activeRuns, setActiveRuns] = useState<Record<string, AgentLiveState>>({});
  const [activeChatSessionId, setActiveChatSessionId] = useState<string | null>(null);
  const [pendingAiPrompt, setPendingAiPrompt] = useState<string | null>(null);
  const [pendingSearchQuery, setPendingSearchQuery] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshAll = useCallback(async () => {
    const [dList, st, cfg, mList] = await Promise.all([
      window.drawerApi.listDrawers(),
      window.drawerApi.getDashboardStats(),
      window.drawerApi.getSettings(),
      window.drawerApi.listModels(),
    ]);
    setDrawers(dList);
    setStats(st);
    setSettings(cfg);
    setModels(mList);
  }, []);

  useEffect(() => {
    void refreshAll();
    void window.drawerApi.getActiveAgentRuns().then((runs) => {
      if (runs.length === 0) return;
      const map: Record<string, AgentLiveState> = {};
      for (const r of runs) map[r.sessionId] = r;
      setActiveRuns(map);
    });

    const unsubScan = window.drawerApi.onScanProgress((ev) => {
      setScanProgress(ev);
      if (ev.status === 'done') {
        void refreshAll();
      }
    });
    const unsubAgent = window.drawerApi.onAgentProgress((state) => {
      setActiveRuns((prev) => ({ ...prev, [state.sessionId]: state }));
      // archive_files writes to SQLite directly, so refresh on every terminal
      // state (including error/cancelled) to avoid a stale unarchived count.
      if (state.status !== 'running') {
        void refreshAll();
      }
    });
    return () => {
      unsubScan();
      unsubAgent();
    };
  }, [refreshAll]);

  // Apply light/dark theme class
  useEffect(() => {
    const root = document.documentElement;
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
    root.classList.toggle('dark', isDark);
  }, [settings.theme]);

  // Global command palette shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleTheme = useCallback(async () => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    const next = await window.drawerApi.updateSettings({ theme: nextTheme });
    setSettings(next);
  }, [settings.theme]);

  const activeModel = models.find((m) => m.isActive) ?? models[0] ?? null;
  const isAnyAiWorking = Object.values(activeRuns).some((r) => r.status === 'running');

  // Memoised so AI streaming ticks never rebuild the island (and its observers).
  const navItems = useMemo<IslandItem[]>(
    () => [
      {
        key: 'drawers',
        label: '工作抽屉',
        icon: <Archive />,
        badge: stats.drawerCount || undefined,
      },
      { key: 'assistant', label: 'AI 助手', icon: <Sparkles />, live: isAnyAiWorking },
      { key: 'discovery', label: '全盘发现', icon: <Compass /> },
      { key: 'agents', label: 'Agent 对话', icon: <MessagesSquare /> },
      { key: 'graph', label: '知识空间', icon: <Network /> },
      { key: 'search', label: '全局检索', icon: <Search /> },
      { key: 'cleanup', label: '磁盘清点', icon: <HardDrive /> },
      { key: 'settings', label: '设置', icon: <Settings /> },
    ],
    [stats.drawerCount, isAnyAiWorking]
  );

  const handleOpenDrawerFromAnywhere = useCallback(
    (id: number) => {
      setSelectedDrawerId(id);
      switchNav('drawers');
    },
    [switchNav]
  );

  const handleAskAi = useCallback(
    (prompt: string) => {
      setPendingAiPrompt(prompt);
      switchNav('assistant');
    },
    [switchNav]
  );

  const handleStartAiInventory = useCallback(
    async (rescanDrives?: string[]) => {
      const res = await window.drawerApi.startFullDiskAiAgent(
        rescanDrives ? { rescanDrives } : undefined
      );
      setActiveChatSessionId(res.sessionId);
      switchNav('assistant');
    },
    [switchNav]
  );

  const handleStartAiInventoryProp = useCallback(
    (drives?: string[]) => {
      void handleStartAiInventory(drives);
    },
    [handleStartAiInventory]
  );

  const handleGoDiscovery = useCallback(() => switchNav('discovery'), [switchNav]);
  const handleGoSettings = useCallback(() => switchNav('settings'), [switchNav]);
  const handleGoGraph = useCallback(() => switchNav('graph'), [switchNav]);
  const handleGoSearch = useCallback(() => switchNav('search'), [switchNav]);
  const handleConsumePendingPrompt = useCallback(() => setPendingAiPrompt(null), []);
  const handleConsumeSearchQuery = useCallback(() => setPendingSearchQuery(null), []);

  const handleNavigate = useCallback((key: string) => switchNav(key as NavKey), [switchNav]);

  const handlePaletteSearch = useCallback(
    (query: string) => {
      setPendingSearchQuery(query);
      switchNav('search');
    },
    [switchNav]
  );

  const handleNewChat = useCallback(async () => {
    const created = await window.drawerApi.createChatSession('新工作对话');
    setActiveChatSessionId(created.id);
    switchNav('assistant');
  }, [switchNav]);

  const handleUpdateSettings = useCallback(async (patch: Partial<AppSettings>) => {
    const next = await window.drawerApi.updateSettings(patch);
    setSettings(next);
  }, []);

  const handleSwitchModel = useCallback(
    async (modelId: number) => {
      await window.drawerApi.setActiveModel(modelId);
      await refreshAll();
      const picked = models.find((m) => m.id === modelId);
      if (picked) notify(`已切换模型：${picked.name} (${picked.modelId})`);
    },
    [models, notify, refreshAll]
  );

  const brand = (
    <button
      type="button"
      onClick={() => switchNav('drawers')}
      className="island-mark"
      aria-label="Drawer 主页"
      title="Drawer · 本地工作档案库"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="3.5" y="3.5" width="17" height="5" rx="1.5" />
        <path d="M5.5 8.5v11h13v-11M9 12.5h6" />
      </svg>
    </button>
  );

  const side = (
    <div className="island-side">
      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        className="island-cmd"
        title="打开指挥台（Ctrl + K）"
      >
        <Command />
        <span>指挥台</span>
        <span className="kbd">Ctrl K</span>
      </button>

      <span className="island-sep" aria-hidden="true" />

      <button
        type="button"
        onClick={() => switchNav('settings')}
        className="engine"
        title="AI 引擎与模型设置"
      >
        <Wick size={26} active={isAnyAiWorking} />
        <span className="engine-copy">
          <small>{isAnyAiWorking ? '灯芯燃烧中' : 'AI 引擎'}</small>
          <strong>{activeModel ? activeModel.name : '本地离线检索'}</strong>
        </span>
      </button>

      <LampToggle dark={settings.theme === 'dark'} onToggle={() => void toggleTheme()} />
    </div>
  );

  return (
    <div className="app-shell">
      <div className="ambient" aria-hidden="true" />
      <div className="desk-mat" aria-hidden="true" />
      <div className="desk-shade" aria-hidden="true" />
      <LampLight />

      <GlassIsland
        items={navItems}
        activeKey={nav}
        onSelect={handleNavigate}
        brand={brand}
        side={side}
      />

      <main className="stage-wrap">
        {visitedTabs.has('drawers') && (
          <div className="view-stage" style={{ display: nav === 'drawers' ? 'block' : 'none' }}>
            <MemoDrawersView
              drawers={drawers}
              stats={stats}
              categories={settings.categories}
              showOtherDrawerCategories={settings.showOtherDrawerCategories ?? true}
              workPulse={settings.workPulse ?? null}
              activeModel={activeModel}
              scanProgress={scanProgress}
              selectedDrawerId={selectedDrawerId}
              onSelectDrawer={setSelectedDrawerId}
              onRefreshAll={refreshAll}
              onAskAi={handleAskAi}
              onStartAiInventory={handleStartAiInventoryProp}
              onGoDiscovery={handleGoDiscovery}
              onGoSettings={handleGoSettings}
              onGoGraph={handleGoGraph}
              onGoSearch={handleGoSearch}
              onPreview={setPreviewPath}
              onNotify={notify}
            />
          </div>
        )}
        {visitedTabs.has('discovery') && (
          <div className="view-stage" style={{ display: nav === 'discovery' ? 'block' : 'none' }}>
            <MemoDiscoveryView
              drawers={drawers}
              unarchivedCount={stats.unarchivedWorkCount}
              activeModel={activeModel}
              scanProgress={scanProgress}
              onRefreshAll={refreshAll}
              onStartAiInventory={handleStartAiInventoryProp}
              onAskAi={handleAskAi}
              onOpenDrawer={handleOpenDrawerFromAnywhere}
              onGoSettings={handleGoSettings}
              onPreview={setPreviewPath}
              onNotify={notify}
            />
          </div>
        )}
        {visitedTabs.has('agents') && (
          <div className="view-stage" style={{ display: nav === 'agents' ? 'block' : 'none' }}>
            <MemoAgentView drawers={drawers} onRefreshAll={refreshAll} onNotify={notify} />
          </div>
        )}
        {visitedTabs.has('cleanup') && (
          <div className="view-stage" style={{ display: nav === 'cleanup' ? 'block' : 'none' }}>
            <MemoCleanupView onNotify={notify} onAskAi={handleAskAi} />
          </div>
        )}
        {visitedTabs.has('search') && (
          <div className="view-stage" style={{ display: nav === 'search' ? 'block' : 'none' }}>
            <MemoSearchView
              drawers={drawers}
              onOpenDrawer={handleOpenDrawerFromAnywhere}
              onRefreshAll={refreshAll}
              onPreview={setPreviewPath}
              onNotify={notify}
              pendingQuery={pendingSearchQuery}
              onConsumePendingQuery={handleConsumeSearchQuery}
            />
          </div>
        )}
        {visitedTabs.has('graph') && (
          <div className="view-stage" style={{ display: nav === 'graph' ? 'block' : 'none' }}>
            <MemoGraphView onOpenDrawer={handleOpenDrawerFromAnywhere} onPreview={setPreviewPath} />
          </div>
        )}
        {visitedTabs.has('assistant') && (
          <div className="view-stage" style={{ display: nav === 'assistant' ? 'block' : 'none' }}>
            <MemoAssistantView
              models={models}
              activeModel={activeModel}
              onSwitchModel={handleSwitchModel}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              activeSessionId={activeChatSessionId}
              onSelectSession={setActiveChatSessionId}
              activeRuns={activeRuns}
              pendingPrompt={pendingAiPrompt}
              onConsumePendingPrompt={handleConsumePendingPrompt}
              onRefreshAll={refreshAll}
              onOpenDrawer={handleOpenDrawerFromAnywhere}
              onGoSettings={handleGoSettings}
              onPreview={setPreviewPath}
              onNotify={notify}
            />
          </div>
        )}
        {visitedTabs.has('settings') && (
          <div className="view-stage" style={{ display: nav === 'settings' ? 'block' : 'none' }}>
            <MemoSettingsView
              models={models}
              drawers={drawers}
              settings={settings}
              onRefreshAll={refreshAll}
              onSettingsUpdated={setSettings}
              onNotify={notify}
            />
          </div>
        )}
      </main>

      <FilePreviewModal
        filePath={previewPath}
        onClose={() => setPreviewPath(null)}
        onSelectPath={(p) => setPreviewPath(p)}
        onNotify={notify}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        navItems={navItems}
        drawers={drawers}
        models={models}
        activeModelId={activeModel?.id ?? null}
        onNavigate={handleNavigate}
        onOpenDrawer={handleOpenDrawerFromAnywhere}
        onSwitchModel={(id) => void handleSwitchModel(id)}
        onNewChat={() => void handleNewChat()}
        onAskAi={handleAskAi}
        onSearch={handlePaletteSearch}
        onPreview={setPreviewPath}
      />

      {toast && (
        <div className="toast glass" role="status">
          <span className="h-1.5 w-1.5 flex-none rounded-full bg-accent" />
          {toast}
        </div>
      )}
    </div>
  );
}
