export type DrawerStatus = 'active' | 'archived' | 'draft';

export type PrivacyMode = 'metadata_only' | 'snippet' | 'full_excerpt';

export type AgentPermissionMode = 'ask' | 'auto_safe' | 'full_access';

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'max';

export type AIProvider =
  | 'openai'
  | 'deepseek'
  | 'kimi'
  | 'qwen'
  | 'claude'
  | 'gemini'
  | 'ollama'
  | 'custom';

export interface WatchedRoot {
  id: number;
  path: string;
  label: string;
  enabled: boolean;
  lastScannedAt: string | null;
  fileCount: number;
  createdAt: string;
}

export interface IndexedFile {
  id: number;
  path: string;
  dirPath: string;
  name: string;
  ext: string;
  size: number;
  mtime: number;
  ctime: number;
  isDir: boolean;
  fileType: FileCategory;
  contentExcerpt: string;
  indexedAt: string;
  existsFlag: boolean;
  rootId: number | null;
}

export type FileCategory =
  | 'code'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'pdf'
  | 'image'
  | 'design'
  | 'video'
  | 'audio'
  | 'archive'
  | 'folder'
  | 'other';

export interface DrawerItem {
  id: number;
  drawerId: number;
  filePath: string;
  displayName: string;
  itemType: 'file' | 'folder';
  role: string;
  note: string;
  addedAt: string;
  existsFlag: boolean;
  drive: string;
  ext: string;
  size: number;
  mtime: number;
  fileType: FileCategory;
}

export interface DrawerTimelineEvent {
  id: number;
  drawerId: number;
  eventDate: string;
  title: string;
  detail: string;
  sourcePath: string | null;
  eventType: 'created' | 'modified' | 'milestone' | 'ai_note';
}

export interface WorkDrawer {
  id: number;
  name: string;
  category: string;
  description: string;
  summary: string;
  tags: string[];
  color: string;
  status: DrawerStatus;
  dateLabel: string;
  isAiGenerated: boolean;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  drives: string[];
  items?: DrawerItem[];
  timeline?: DrawerTimelineEvent[];
}

export interface AIModelConfig {
  id: number;
  name: string;
  provider: AIProvider;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  embeddingModel: string;
  isActive: boolean;
  createdAt: string;
}

export interface WorkPulseSettings {
  categories: string[];
  showAll: boolean;
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system';
  privacyMode: PrivacyMode;
  agentPermissionMode: AgentPermissionMode;
  agentCustomRules?: string;
  maxSnippetChars: number;
  maxFileSizeMb: number;
  excludedDirs: string[];
  excludedPatterns: string[];
  autoWatch: boolean;
  categories: string[];
  /** Include category labels found on existing drawers in the home filters. */
  showOtherDrawerCategories?: boolean;
  /** Null or absent uses the automatic activity rows. */
  workPulse?: WorkPulseSettings | null;
  /** Model context window in tokens (e.g. DeepSeek 1M). */
  contextWindowTokens: number;
  /** Auto-compaction trigger in tokens; 0 disables automatic compaction. */
  compactThresholdTokens: number;
  /** Reasoning effort sent to supported models: high / max etc. */
  reasoningEffort?: ReasoningEffort;
}

export interface NoDrawerMark {
  id: number;
  path: string;
  itemType: 'file' | 'folder';
  note: string;
  createdAt: string;
}

export interface TokenUsageStats {
  calls: number;
  promptTokens: number;
  cacheReadTokens: number;
  cacheMissTokens: number;
  cacheWriteTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitRate: number;
}

export interface DashboardStats {
  drawerCount: number;
  associatedFileCount: number;
  indexedFileCount: number;
  /** Raw unarchived total, including toolchain/build noise. */
  unarchivedCount: number;
  /** Unarchived files that look like real user work (noise excluded). */
  unarchivedWorkCount: number;
  /** Unarchived files classified as toolchain/dependency/build noise. */
  unarchivedNoiseCount: number;
  /** Paths explicitly moved to "none" (hidden from unarchived, not in a drawer). */
  noDrawerCount: number;
  rootCount: number;
  indexStatus: 'idle' | 'scanning' | 'ready';
  lastScannedAt: string | null;
}

export interface DriveInfo {
  letter: string;
  path: string;
  label: string;
  totalBytes: number;
  freeBytes: number;
  isSystemDrive: boolean;
}

export interface StorageFootprint {
  dbSizeBytes: number;
  memoryRssBytes: number;
  candidateCount: number;
  indexedFileCount: number;
}

export interface ProjectCandidate {
  id: number;
  path: string;
  name: string;
  drive: string;
  kind: 'code_project' | 'doc_folder' | 'design_folder' | 'loose_cluster';
  markers: string[];
  fileCount: number;
  sampleFiles: string[];
  snippet: string;
  latestMtime: number;
  scannedAt: string;
}

export interface FullDiskAnalysisResult {
  summary: string;
  suggestions: DiscoverySuggestion[];
  candidateCount: number;
  usedAi: boolean;
  footprint: StorageFootprint;
}

export interface ScanProgressEvent {
  rootId?: number;
  rootPath?: string;
  mode?: 'root' | 'full_disk';
  status: 'scanning' | 'extracting' | 'embedding' | 'analyzing' | 'done' | 'cancelled' | 'error';
  scannedDirs?: number;
  scannedFiles: number;
  indexedFiles: number;
  candidateCount?: number;
  memoryMb?: number;
  dbSizeMb?: number;
  currentFile?: string;
  message?: string;
}

export interface SearchHit {
  file: IndexedFile;
  score: number;
  keywordScore: number;
  semanticScore: number;
  snippet: string;
  drawerIds: number[];
  drawerNames: string[];
}

export interface HybridSearchResult {
  query: string;
  mode: 'hybrid' | 'keyword' | 'semantic' | 'ai';
  drawers: WorkDrawer[];
  files: SearchHit[];
  aiSummary?: string;
  aiExpandedTerms?: string[];
  tookMs: number;
}

export interface DiscoverySuggestion {
  id: string;
  name: string;
  category: string;
  description: string;
  dateLabel: string;
  tags: string[];
  confidence: number;
  reason: string;
  source: 'heuristic' | 'ai';
  items: {
    filePath: string;
    displayName: string;
    itemType: 'file' | 'folder';
    role: string;
  }[];
}

export interface GraphNode {
  id: string;
  label: string;
  kind: 'drawer' | 'drive' | 'directory' | 'file';
  category?: string;
  color?: string;
  path?: string;
  drawerId?: number;
  meta?: string;
}

export interface GraphEdge {
  source: string;
  target: string;
  label?: string;
}

export interface KnowledgeGraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface FilePreviewData {
  path: string;
  name: string;
  ext: string;
  fileType: FileCategory;
  size: number;
  mtime: number;
  exists: boolean;
  previewKind: 'text' | 'image' | 'pdf' | 'directory' | 'unsupported';
  textContent?: string;
  mediaUrl?: string;
  dirEntries?: { name: string; path: string; isDir: boolean; size: number; mtime: number }[];
  truncated?: boolean;
  error?: string;
}

export interface AgentProposal {
  id: string;
  action: 'create_drawer' | 'add_items' | 'update_drawer' | 'run_command' | 'file_operation';
  title: string;
  reason: string;
  riskLevel?: 'low' | 'medium' | 'high';
  drawerId?: number;
  drawerName?: string;
  category?: string;
  description?: string;
  tags?: string[];
  items?: {
    filePath: string;
    displayName: string;
    itemType: 'file' | 'folder';
    role?: string;
  }[];
  // For run_command proposal (requires user confirmation)
  command?: string;
  cwd?: string;
  // For file_operation proposal (requires user confirmation)
  fileOp?: {
    kind: 'create_file' | 'write_file' | 'mkdir' | 'rename' | 'move' | 'copy' | 'trash';
    sourcePath: string;
    targetPath?: string;
    content?: string;
  };
  applied?: boolean;
  executionOutput?: string;
}

export interface ChatAttachment {
  id: string;
  filePath?: string;
  name: string;
  kind: 'image' | 'file';
  mimeType: string;
  size: number;
  dataUrl?: string; // For images (thumbnail / multimodal vision)
  extractedText?: string; // For documents / code / PDF / Office
}

export interface AgentToolTrace {
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

export interface AgentLiveStep {
  id: string;
  kind: 'tool' | 'cmd' | 'network' | 'thinking';
  label: string;
  detail?: string;
  status: 'running' | 'done' | 'error';
}

export type ApprovalDecision = 'deny' | 'allow_once' | 'allow_session';

export interface AgentTodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export type AgentMessagePart =
  | {
      id: string;
      type: 'thinking';
      round: number;
      text: string;
      status: 'streaming' | 'done';
      durationMs?: number;
    }
  | {
      id: string;
      type: 'text';
      round: number;
      text: string;
    }
  | {
      id: string;
      type: 'tool';
      round: number;
      toolCallId: string;
      name: string;
      label: string;
      args: Record<string, unknown>;
      status: 'running' | 'waiting_approval' | 'done' | 'error' | 'rejected';
      summary: string;
      output?: string;
      diff?: string;
      durationMs?: number;
    }
  | {
      id: string;
      type: 'todo';
      round: number;
      items: AgentTodoItem[];
    };

export interface AgentTurnUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  rounds: number;
  modelId: string;
  modelName: string;
  /** Prompt tokens served from the provider cache. */
  cacheReadTokens?: number;
  /** Prompt tokens that were not served from cache. */
  cacheMissTokens?: number;
  /** Prompt tokens written to the provider cache. */
  cacheWriteTokens?: number;
  /** cacheReadTokens / promptTokens, 0..1. */
  cacheHitRate?: number;
}

export interface ExternalConversation {
  id: number;
  agentId: string;
  agentName: string;
  sessionId: string;
  title: string;
  projectPath: string;
  sourcePath: string;
  sourceFormat: string;
  messageCount: number;
  sizeBytes: number;
  fileMtime: number;
  createdAt: string;
  updatedAt: string;
  attachedDrawerIds: number[];
  attachedDrawerNames: string[];
}

export interface ExternalConversationMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  text: string;
  timestamp?: string;
}

export interface ExternalAgentSummary {
  id: string;
  name: string;
  description: string;
  conversationCount: number;
  readableCount: number;
  indexOnlyCount: number;
  lastUpdatedAt: string | null;
  lastScanAt: string | null;
  available: boolean;
}

export interface ExternalChatScanResult {
  agents: ExternalAgentSummary[];
  total: number;
  added: number;
  updated: number;
  removed: number;
  scannedAt: string;
  lastScanAt: string | null;
}

export interface ExternalChatScanProgress {
  status: 'scanning' | 'done';
  agentId?: string;
  agentName?: string;
  scanned: number;
  total: number;
  message: string;
}

export interface JunkItem {
  id: string;
  agentId: string;
  agentName: string;
  path: string;
  name: string;
  kind: 'cache' | 'log' | 'temp' | 'sandbox' | 'build' | 'empty' | 'work' | 'data';
  sizeBytes: number;
  fileCount: number;
  lastModified: number;
  /** Safe to remove with the Recycle Bin without losing chats or user documents. */
  safe: boolean;
  note: string;
}

export interface JunkAgentGroup {
  agentId: string;
  agentName: string;
  rootPath: string;
  totalBytes: number;
  dataBytes: number;
  fileCount: number;
  items: JunkItem[];
}

export interface JunkInventory {
  rootPath: string;
  scannedAt: string;
  totalBytes: number;
  junkBytes: number;
  fileCount: number;
  groups: JunkAgentGroup[];
}

export interface JunkCleanResult {
  ok: boolean;
  cleaned: number;
  freedBytes: number;
  errors: string[];
}

export interface AgentMemory {
  id: number;
  content: string;
  category: string;
  source: 'user' | 'agent';
  createdAt: string;
}

export interface AgentPendingApproval {
  approvalId: string;
  sessionId: string;
  kind: 'command' | 'file_operation';
  title: string;
  reason: string;
  riskLevel: 'low' | 'medium' | 'high';
  command?: string;
  cwd?: string;
  diff?: string;
  allowSessionScope?: string;
  allowSessionLabel?: string;
  fileOp?: {
    kind: 'create_file' | 'write_file' | 'edit_file' | 'mkdir' | 'rename' | 'move' | 'copy' | 'trash';
    sourcePath: string;
    targetPath?: string;
    content?: string;
  };
}

export interface AgentLiveState {
  runId: string;
  sessionId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  phase:
    | 'preparing'
    | 'scanning'
    | 'running_tools'
    | 'waiting_approval'
    | 'connecting'
    | 'retrying'
    | 'thinking'
    | 'streaming'
    | 'done'
    | 'error'
    | 'cancelled';
  phaseLabel: string;
  startedAt: number;
  currentRound: number;
  maxRounds: number;
  parts: AgentMessagePart[];
  todos: AgentTodoItem[];
  steps: AgentLiveStep[];
  thinkingText: string;
  streamText: string;
  usage?: AgentTurnUsage;
  pendingApproval?: AgentPendingApproval | null;
  errorMessage?: string;
}

export interface ChatMessage {
  id: number;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  thinkingText?: string;
  parts?: AgentMessagePart[];
  usage?: AgentTurnUsage;
  isCompacted?: boolean;
  attachments?: ChatAttachment[];
  toolTraces?: AgentToolTrace[];
  referencedPaths?: string[];
  proposals?: AgentProposal[];
  createdAt: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface DrawerApi {
  // Stats & Settings
  getDashboardStats: () => Promise<DashboardStats>;
  getTokenUsageStats: () => Promise<TokenUsageStats>;
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;

  // Watched roots & scanning
  listDrives: () => Promise<DriveInfo[]>;
  getFootprint: () => Promise<StorageFootprint>;
  compactDatabase: () => Promise<StorageFootprint>;
  listRoots: () => Promise<WatchedRoot[]>;
  addRoot: (dirPath?: string) => Promise<WatchedRoot | null>;
  removeRoot: (rootId: number) => Promise<void>;
  toggleRoot: (rootId: number, enabled: boolean) => Promise<void>;
  scanRoot: (rootId?: number) => Promise<{ scanned: number; indexed: number }>;
  startFullDiskScan: (options: {
    drives: string[];
  }) => Promise<{
    scannedDirs: number;
    scannedFiles: number;
    candidateCount: number;
    cancelled: boolean;
    footprint: StorageFootprint;
  }>;
  cancelScan: () => Promise<void>;
  listProjectCandidates: () => Promise<ProjectCandidate[]>;
  analyzeFullDiskWithAi: () => Promise<FullDiskAnalysisResult>;
  onScanProgress: (cb: (ev: ScanProgressEvent) => void) => () => void;

  // Drawers CRUD & Virtual Drawer operations
  listDrawers: (filter?: { category?: string; query?: string; status?: string }) => Promise<WorkDrawer[]>;
  getDrawer: (id: number) => Promise<WorkDrawer | null>;
  createDrawer: (input: {
    name: string;
    category: string;
    description?: string;
    summary?: string;
    tags?: string[];
    color?: string;
    dateLabel?: string;
    isAiGenerated?: boolean;
    items?: { filePath: string; displayName?: string; itemType?: 'file' | 'folder'; role?: string }[];
  }) => Promise<WorkDrawer>;
  updateDrawer: (
    id: number,
    patch: Partial<{
      name: string;
      category: string;
      description: string;
      summary: string;
      tags: string[];
      color: string;
      status: DrawerStatus;
      dateLabel: string;
    }>
  ) => Promise<WorkDrawer | null>;
  deleteDrawer: (id: number) => Promise<void>;
  mergeDrawers: (sourceId: number, targetId: number) => Promise<WorkDrawer | null>;
  splitDrawer: (sourceId: number, newName: string, itemIds: number[]) => Promise<WorkDrawer | null>;
  addItemsToDrawer: (
    drawerId: number,
    items: { filePath: string; displayName?: string; itemType?: 'file' | 'folder'; role?: string; note?: string }[]
  ) => Promise<WorkDrawer | null>;
  removeItemFromDrawer: (drawerId: number, itemId: number) => Promise<void>;
  pickPathsForDrawer: (mode: 'files' | 'folder') => Promise<string[]>;
  addTimelineEvent: (
    drawerId: number,
    ev: { eventDate: string; title: string; detail?: string; eventType?: DrawerTimelineEvent['eventType'] }
  ) => Promise<DrawerTimelineEvent>;
  refreshDrawerDossier: (drawerId: number, useAi: boolean) => Promise<WorkDrawer | null>;

  // Discovery & Unarchived
  discoverWork: (useAi: boolean) => Promise<DiscoverySuggestion[]>;
  listUnarchivedFiles: (limit?: number, offset?: number, query?: string) => Promise<{
    total: number;
    items: IndexedFile[];
  }>;
  markNoDrawer: (
    items: { filePath: string; itemType?: 'file' | 'folder' }[],
    note?: string
  ) => Promise<{ marked: number; total: number }>;
  listNoDrawerMarks: (
    limit?: number,
    offset?: number,
    query?: string
  ) => Promise<{ total: number; items: NoDrawerMark[] }>;
  unmarkNoDrawer: (filePath: string) => Promise<void>;
  acceptDiscoverySuggestion: (suggestion: DiscoverySuggestion) => Promise<WorkDrawer>;

  // Search & Preview & Graph
  search: (query: string, mode: 'hybrid' | 'keyword' | 'semantic' | 'ai') => Promise<HybridSearchResult>;
  previewFile: (filePath: string) => Promise<FilePreviewData>;
  getKnowledgeGraph: () => Promise<KnowledgeGraphData>;

  // Windows File Location & OS Integration
  openFile: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  showInFolder: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  openTerminalInFolder: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  copyPath: (filePath: string) => Promise<void>;

  // Models & AI Assistant
  listModels: () => Promise<AIModelConfig[]>;
  saveModel: (model: Omit<AIModelConfig, 'id' | 'createdAt'> & { id?: number }) => Promise<AIModelConfig>;
  deleteModel: (id: number) => Promise<void>;
  setActiveModel: (id: number) => Promise<void>;
  testModelConnection: (model: Partial<AIModelConfig>) => Promise<{ ok: boolean; message: string; models?: string[] }>;

  // Chat sessions & Agent
  listChatSessions: () => Promise<ChatSession[]>;
  getChatMessages: (sessionId: string) => Promise<ChatMessage[]>;
  createChatSession: (title?: string) => Promise<ChatSession>;
  deleteChatSession: (sessionId: string) => Promise<void>;
  sendAgentMessage: (sessionId: string, prompt: string, attachments?: ChatAttachment[]) => Promise<ChatMessage>;
  sendAgentMessageAsync: (sessionId: string, prompt: string, attachments?: ChatAttachment[]) => Promise<{ started: boolean }>;
  pickChatAttachments: () => Promise<ChatAttachment[]>;
  prepareChatAttachmentFromPath: (filePath: string) => Promise<ChatAttachment | null>;
  getDroppedFilePath: (file: File) => string;
  startFullDiskAiAgent: (options?: { sessionId?: string; rescanDrives?: string[] }) => Promise<{ sessionId: string }>;
  getActiveAgentRuns: () => Promise<AgentLiveState[]>;
  resolveAgentApproval: (
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision
  ) => Promise<void>;
  cancelAgentRun: (sessionId: string) => Promise<void>;
  compactChatSession: (sessionId: string) => Promise<{ ok: boolean; summary?: string; message: string }>;
  editAndResendMessage: (
    sessionId: string,
    messageId: number,
    newPrompt: string
  ) => Promise<{ started: boolean }>;
  regenerateAssistantMessage: (
    sessionId: string,
    assistantMessageId: number
  ) => Promise<{ started: boolean }>;
  listAgentMemories: () => Promise<AgentMemory[]>;
  addAgentMemory: (content: string, category?: string) => Promise<AgentMemory>;
  deleteAgentMemory: (id: number) => Promise<void>;
  onAgentProgress: (cb: (state: AgentLiveState) => void) => () => void;
  applyAgentProposal: (
    messageId: number,
    proposalId: string
  ) => Promise<{ ok: boolean; drawer?: WorkDrawer; output?: string; message: string }>;

  // External agent chat archives & junk inventory
  listExternalAgents: () => Promise<ExternalAgentSummary[]>;
  scanExternalConversations: () => Promise<ExternalChatScanResult>;
  listExternalConversations: (filter?: {
    agentId?: string;
    query?: string;
    drawerId?: number;
    limit?: number;
  }) => Promise<ExternalConversation[]>;
  getExternalConversationMessages: (id: number) => Promise<{
    conversation: ExternalConversation;
    messages: ExternalConversationMessage[];
  }>;
  deleteExternalConversation: (
    id: number,
    options?: { deleteWorkFolder?: boolean; workFolder?: string }
  ) => Promise<{ ok: boolean; message: string; removedWorkFolder?: boolean }>;
  attachConversationToDrawer: (conversationId: number, drawerId: number) => Promise<void>;
  detachConversationFromDrawer: (conversationId: number, drawerId: number) => Promise<void>;
  listDrawerConversations: (drawerId: number) => Promise<ExternalConversation[]>;
  onExternalChatScan: (cb: (ev: ExternalChatScanProgress) => void) => () => void;
  scanJunkInventory: (forceRefresh?: boolean) => Promise<JunkInventory>;
  cleanJunkItems: (paths: string[]) => Promise<JunkCleanResult>;

  // Demo / Export
  seedSampleWorkspace: () => Promise<{ rootPath: string; drawerCount: number }>;
  exportArchiveJson: () => Promise<{ ok: boolean; filePath?: string }>;
}
