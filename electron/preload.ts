import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AgentLiveState,
  DrawerApi,
  ExternalChatScanProgress,
  ScanProgressEvent,
} from '../shared/types';

const drawerApi: DrawerApi = {
  getDashboardStats: () => ipcRenderer.invoke('stats:get'),
  getTokenUsageStats: () => ipcRenderer.invoke('stats:tokenUsage'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),

  listDrives: () => ipcRenderer.invoke('drives:list'),
  getFootprint: () => ipcRenderer.invoke('storage:footprint'),
  compactDatabase: () => ipcRenderer.invoke('storage:compact'),
  listRoots: () => ipcRenderer.invoke('roots:list'),
  addRoot: (dirPath) => ipcRenderer.invoke('roots:add', dirPath),
  removeRoot: (rootId) => ipcRenderer.invoke('roots:remove', rootId),
  toggleRoot: (rootId, enabled) => ipcRenderer.invoke('roots:toggle', rootId, enabled),
  scanRoot: (rootId) => ipcRenderer.invoke('roots:scan', rootId),
  startFullDiskScan: (options) => ipcRenderer.invoke('scan:fullDisk', options),
  cancelScan: () => ipcRenderer.invoke('scan:cancel'),
  listProjectCandidates: () => ipcRenderer.invoke('discovery:candidates'),
  analyzeFullDiskWithAi: () => ipcRenderer.invoke('discovery:analyzeFullDisk'),
  onScanProgress: (cb: (ev: ScanProgressEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ScanProgressEvent) => cb(payload);
    ipcRenderer.on('scan:progress', handler);
    return () => ipcRenderer.removeListener('scan:progress', handler);
  },

  listDrawers: (filter) => ipcRenderer.invoke('drawers:list', filter),
  getDrawer: (id) => ipcRenderer.invoke('drawers:get', id),
  createDrawer: (input) => ipcRenderer.invoke('drawers:create', input),
  updateDrawer: (id, patch) => ipcRenderer.invoke('drawers:update', id, patch),
  deleteDrawer: (id) => ipcRenderer.invoke('drawers:delete', id),
  mergeDrawers: (sourceId, targetId) => ipcRenderer.invoke('drawers:merge', sourceId, targetId),
  splitDrawer: (sourceId, newName, itemIds) => ipcRenderer.invoke('drawers:split', sourceId, newName, itemIds),
  addItemsToDrawer: (drawerId, items) => ipcRenderer.invoke('drawers:addItems', drawerId, items),
  removeItemFromDrawer: (drawerId, itemId) => ipcRenderer.invoke('drawers:removeItem', drawerId, itemId),
  pickPathsForDrawer: (mode) => ipcRenderer.invoke('drawers:pickPaths', mode),
  addTimelineEvent: (drawerId, ev) => ipcRenderer.invoke('drawers:addTimeline', drawerId, ev),
  refreshDrawerDossier: (drawerId, useAi) => ipcRenderer.invoke('drawers:refreshDossier', drawerId, useAi),

  discoverWork: (useAi) => ipcRenderer.invoke('discovery:run', useAi),
    listUnarchivedFiles: (limit, offset, query) =>
    ipcRenderer.invoke('discovery:unarchived', limit, offset, query),
  markNoDrawer: (items, note) => ipcRenderer.invoke('discovery:markNoDrawer', items, note),
  listNoDrawerMarks: (limit, offset, query) =>
    ipcRenderer.invoke('discovery:listNoDrawer', limit, offset, query),
  unmarkNoDrawer: (filePath) => ipcRenderer.invoke('discovery:unmarkNoDrawer', filePath),
  acceptDiscoverySuggestion: (suggestion) => ipcRenderer.invoke('discovery:accept', suggestion),

  search: (query, mode) => ipcRenderer.invoke('search:run', query, mode),
  previewFile: (filePath) => ipcRenderer.invoke('preview:file', filePath),
  getKnowledgeGraph: () => ipcRenderer.invoke('graph:get'),

  openFile: (filePath) => ipcRenderer.invoke('os:openFile', filePath),
  showInFolder: (filePath) => ipcRenderer.invoke('os:showInFolder', filePath),
  openTerminalInFolder: (filePath) => ipcRenderer.invoke('os:openTerminal', filePath),
  copyPath: (filePath) => ipcRenderer.invoke('os:copyPath', filePath),

  listModels: () => ipcRenderer.invoke('models:list'),
  saveModel: (model) => ipcRenderer.invoke('models:save', model),
  deleteModel: (id) => ipcRenderer.invoke('models:delete', id),
  setActiveModel: (id) => ipcRenderer.invoke('models:setActive', id),
  testModelConnection: (model) => ipcRenderer.invoke('models:test', model),

  listChatSessions: () => ipcRenderer.invoke('chat:listSessions'),
  getChatMessages: (sessionId) => ipcRenderer.invoke('chat:getMessages', sessionId),
  createChatSession: (title) => ipcRenderer.invoke('chat:createSession', title),
  deleteChatSession: (sessionId) => ipcRenderer.invoke('chat:deleteSession', sessionId),
  sendAgentMessage: (sessionId, prompt, attachments) =>
    ipcRenderer.invoke('chat:send', sessionId, prompt, attachments),
  sendAgentMessageAsync: (sessionId, prompt, attachments) =>
    ipcRenderer.invoke('chat:sendAsync', sessionId, prompt, attachments),
  pickChatAttachments: () => ipcRenderer.invoke('chat:pickAttachments'),
  prepareChatAttachmentFromPath: (filePath) =>
    ipcRenderer.invoke('chat:prepareAttachmentFromPath', filePath),
  getDroppedFilePath: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  startFullDiskAiAgent: (options) => ipcRenderer.invoke('chat:startFullDiskInventory', options),
  resolveAgentApproval: (sessionId, approvalId, decision) =>
    ipcRenderer.invoke('chat:resolveApproval', sessionId, approvalId, decision),
  getActiveAgentRuns: () => ipcRenderer.invoke('chat:getActiveRuns'),
  cancelAgentRun: (sessionId) => ipcRenderer.invoke('chat:cancelRun', sessionId),
  compactChatSession: (sessionId) => ipcRenderer.invoke('chat:compactSession', sessionId),
  editAndResendMessage: (sessionId, messageId, newPrompt) =>
    ipcRenderer.invoke('chat:editAndResend', sessionId, messageId, newPrompt),
  regenerateAssistantMessage: (sessionId, assistantMessageId) =>
    ipcRenderer.invoke('chat:regenerate', sessionId, assistantMessageId),
  listAgentMemories: () => ipcRenderer.invoke('memory:list'),
  addAgentMemory: (content, category) => ipcRenderer.invoke('memory:add', content, category),
  deleteAgentMemory: (id) => ipcRenderer.invoke('memory:delete', id),
  onAgentProgress: (cb: (state: AgentLiveState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentLiveState) => cb(payload);
    ipcRenderer.on('agent:progress', handler);
    return () => ipcRenderer.removeListener('agent:progress', handler);
  },
  applyAgentProposal: (messageId, proposalId) => ipcRenderer.invoke('chat:applyProposal', messageId, proposalId),

  listExternalAgents: () => ipcRenderer.invoke('external:listAgents'),
  scanExternalConversations: () => ipcRenderer.invoke('external:scan'),
  listExternalConversations: (filter) => ipcRenderer.invoke('external:list', filter),
  getExternalConversationMessages: (id) => ipcRenderer.invoke('external:getMessages', id),
  deleteExternalConversation: (id, options) =>
    ipcRenderer.invoke('external:delete', id, options),
  attachConversationToDrawer: (conversationId, drawerId) =>
    ipcRenderer.invoke('external:attach', conversationId, drawerId),
  detachConversationFromDrawer: (conversationId, drawerId) =>
    ipcRenderer.invoke('external:detach', conversationId, drawerId),
  listDrawerConversations: (drawerId) => ipcRenderer.invoke('external:drawerConversations', drawerId),
  onExternalChatScan: (cb: (ev: ExternalChatScanProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ExternalChatScanProgress) => cb(payload);
    ipcRenderer.on('external:scanProgress', handler);
    return () => ipcRenderer.removeListener('external:scanProgress', handler);
  },
  scanJunkInventory: (forceRefresh) => ipcRenderer.invoke('junk:scan', forceRefresh),
  cleanJunkItems: (paths) => ipcRenderer.invoke('junk:clean', paths),

  seedSampleWorkspace: () => ipcRenderer.invoke('workspace:seedSample'),
  exportArchiveJson: () => ipcRenderer.invoke('workspace:exportJson'),
};

contextBridge.exposeInMainWorld('drawerApi', drawerApi);
