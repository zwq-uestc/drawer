import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, screen, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  AIModelConfig,
  AppSettings,
  ApprovalDecision,
  ChatAttachment,
  DiscoverySuggestion,
} from '../shared/types';
import { DrawerDatabase } from './db/database';
import { AIService } from './services/ai';
import { WorkDiscoveryService } from './services/discovery';
import { ExternalChatService } from './services/externalChats';
import { JunkInventoryService } from './services/junkInventory';
import { extractFileText, isSensitiveFile } from './services/extractor';
import { getFilePreview } from './services/preview';
import { seedSampleWorkspace } from './services/sample';
import { WorkspaceScanner } from './services/scanner';
import { HybridSearchService } from './services/search';

let mainWindow: BrowserWindow | null = null;
let db: DrawerDatabase | null = null;
let scanner: WorkspaceScanner | null = null;
let searchService: HybridSearchService;
let discoveryService: WorkDiscoveryService;
let aiService: AIService;
let externalChats: ExternalChatService;
let junkInventory: JunkInventoryService;
let externalScanTimer: NodeJS.Timeout | null = null;
let isShuttingDown = false;

// Enforce single instance on Windows so two Drawer.exe instances never fight over SQLite locks
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'drawer-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

function createWindow(): void {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const initialWidth = Math.min(1320, Math.max(860, workArea.width - 32));
  const initialHeight = Math.min(860, Math.max(520, workArea.height - 32));

  mainWindow = new BrowserWindow({
    width: initialWidth,
    height: initialHeight,
    minWidth: 860,
    minHeight: 520,
    title: 'Drawer · AI 本地工作档案库',
    backgroundColor: '#F3F5F9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerProtocol(): void {
  protocol.handle('drawer-file', async (request) => {
    try {
      const url = new URL(request.url);
      const targetPath = url.searchParams.get('path');
      if (!targetPath) return new Response('Missing path', { status: 400 });
      const resolved = path.resolve(targetPath);
      if (!fs.existsSync(resolved)) return new Response('Not found', { status: 404 });

      const ext = path.extname(resolved).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.bmp': 'image/bmp',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
        '.pdf': 'application/pdf',
      };
      const mime = mimeMap[ext];
      if (!mime) return new Response('Unsupported preview mime', { status: 403 });

      const data = fs.readFileSync(resolved);
      return new Response(data, {
        status: 200,
        headers: { 'Content-Type': mime },
      });
    } catch {
      return new Response('Internal error', { status: 500 });
    }
  });
}

const CHAT_IMAGE_MIMES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

async function buildChatAttachment(filePath: string, activeDb: DrawerDatabase): Promise<ChatAttachment | null> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) return null;
  let st: fs.Stats;
  try {
    st = fs.statSync(resolved);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }
  const name = path.basename(resolved);
  const ext = path.extname(name).toLowerCase();
  const imgMime = CHAT_IMAGE_MIMES[ext];
  const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  if (imgMime) {
    // Cap image size to 10MB for safe base64 vision upload
    if (st.size > 10 * 1024 * 1024) return null;
    const b64 = fs.readFileSync(resolved).toString('base64');
    return {
      id,
      filePath: resolved,
      name,
      kind: 'image',
      mimeType: imgMime,
      size: st.size,
      dataUrl: `data:${imgMime};base64,${b64}`,
    };
  }

  const settings = activeDb.getSettings();
  if (isSensitiveFile(name, settings.excludedPatterns)) {
    return {
      id,
      filePath: resolved,
      name,
      kind: 'file',
      mimeType: 'application/octet-stream',
      size: st.size,
      extractedText: '[该文件命中敏感/密钥文件保护规则，已阻止读取正文]',
    };
  }

  const extracted = await extractFileText(resolved, {
    maxChars: 24000,
    maxFileSizeMb: settings.maxFileSizeMb,
    extraSensitivePatterns: settings.excludedPatterns,
  });

  return {
    id,
    filePath: resolved,
    name,
    kind: 'file',
    mimeType: 'text/plain',
    size: st.size,
    extractedText: extracted,
  };
}

function registerIpcHandlers(activeDb: DrawerDatabase, activeScanner: WorkspaceScanner): void {
  const db = activeDb;
  const scanner = activeScanner;
  // Stats & Settings
  ipcMain.handle('stats:get', () => db.getDashboardStats());
  ipcMain.handle('stats:tokenUsage', () => db.getTokenUsageStats());
  ipcMain.handle('settings:get', () => db.getSettings());
  ipcMain.handle('settings:update', (_e, patch: Partial<AppSettings>) => {
    const next = db.updateSettings(patch);
    scanner.syncWatchers();
    return next;
  });

  // Roots & Scanning
  ipcMain.handle('drives:list', () => scanner.listWindowsDrives());
  ipcMain.handle('storage:footprint', () => db.getFootprint());
  ipcMain.handle('storage:compact', () => db.compactDatabase());
  ipcMain.handle('roots:list', () => db.listRoots());
  ipcMain.handle('roots:add', async (_e, dirPath?: string) => {
    let target = dirPath;
    if (!target) {
      const picked = await dialog.showOpenDialog(mainWindow!, {
        title: '选择要纳入 Drawer 的工作目录（只读索引，不移动原文件）',
        properties: ['openDirectory'],
      });
      if (picked.canceled || picked.filePaths.length === 0) return null;
      target = picked.filePaths[0];
    }
    const root = db.addRoot(target);
    scanner.syncWatchers();
    return root;
  });
  ipcMain.handle('roots:remove', (_e, rootId: number) => {
    db.removeRoot(rootId);
    scanner.syncWatchers();
  });
  ipcMain.handle('roots:toggle', (_e, rootId: number, enabled: boolean) => {
    db.toggleRoot(rootId, enabled);
    scanner.syncWatchers();
  });
  ipcMain.handle('roots:scan', async (_e, rootId?: number) => {
    return scanner.scanRoots(rootId);
  });
  ipcMain.handle('scan:fullDisk', async (_e, options: { drives: string[] }) => {
    return scanner.fullDiskScan(options?.drives ?? []);
  });
  ipcMain.handle('scan:cancel', () => {
    scanner.cancelScan();
  });
  ipcMain.handle('discovery:candidates', () => db.listProjectCandidates(4000));
  ipcMain.handle('discovery:analyzeFullDisk', async () => aiService.analyzeFullDiskWithAi());

  // Drawers
  ipcMain.handle('drawers:list', (_e, filter) => db.listDrawers(filter));
  ipcMain.handle('drawers:get', (_e, id: number) => db.getDrawer(id));
  ipcMain.handle('drawers:create', (_e, input) => db.createDrawer(input));
  ipcMain.handle('drawers:update', (_e, id: number, patch) => db.updateDrawer(id, patch));
  ipcMain.handle('drawers:delete', (_e, id: number) => db.deleteDrawer(id));
  ipcMain.handle('drawers:merge', (_e, sourceId: number, targetId: number) =>
    db.mergeDrawers(sourceId, targetId)
  );
  ipcMain.handle('drawers:split', (_e, sourceId: number, newName: string, itemIds: number[]) =>
    db.splitDrawer(sourceId, newName, itemIds)
  );
  ipcMain.handle('drawers:addItems', (_e, drawerId: number, items) =>
    db.addItemsToDrawer(drawerId, items)
  );
  ipcMain.handle('drawers:removeItem', (_e, drawerId: number, itemId: number) =>
    db.removeItemFromDrawer(drawerId, itemId)
  );
  ipcMain.handle('drawers:pickPaths', async (_e, mode: 'files' | 'folder') => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: mode === 'folder' ? '关联文件夹到虚拟抽屉（不移动原目录）' : '关联文件到虚拟抽屉（不移动原文件）',
      properties: mode === 'folder' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
    });
    return picked.canceled ? [] : picked.filePaths;
  });
  ipcMain.handle('drawers:addTimeline', (_e, drawerId: number, ev) =>
    db.addTimelineEvent(drawerId, ev)
  );
  ipcMain.handle('drawers:refreshDossier', async (_e, drawerId: number, useAi: boolean) =>
    aiService.refreshDrawerDossier(drawerId, useAi)
  );

  // Discovery & Unarchived
  ipcMain.handle('discovery:run', async (_e, useAi: boolean) => {
    return useAi ? aiService.discoverWithAi() : discoveryService.discoverHeuristic();
  });
  ipcMain.handle('discovery:unarchived', (_e, limit = 100, offset = 0, query = '') =>
    db.listUnarchivedFiles(limit, offset, query)
  );
  ipcMain.handle(
    'discovery:markNoDrawer',
    (_e, items: Array<{ filePath: string; itemType?: 'file' | 'folder' }>, note?: string) => {
      const marked = db.markPathsAsNoDrawer(items, note);
      return { marked, total: db.countNoDrawerMarks() };
    }
  );
  ipcMain.handle('discovery:listNoDrawer', (_e, limit = 50, offset = 0, query = '') =>
    db.listNoDrawerMarks(limit, offset, query)
  );
  ipcMain.handle('discovery:unmarkNoDrawer', (_e, filePath: string) =>
    db.unmarkNoDrawer(filePath)
  );
  ipcMain.handle('discovery:accept', (_e, suggestion: DiscoverySuggestion) => {
    return db.createDrawer({
      name: suggestion.name,
      category: suggestion.category,
      description: suggestion.description,
      tags: suggestion.tags,
      dateLabel: suggestion.dateLabel,
      isAiGenerated: suggestion.source === 'ai',
      items: suggestion.items,
    });
  });

  // Search, Preview, Knowledge Graph
  ipcMain.handle('search:run', async (_e, query: string, mode: 'hybrid' | 'keyword' | 'semantic' | 'ai') => {
    if (mode === 'ai') return aiService.aiSearch(query);
    return searchService.searchLocal(query, mode);
  });
  ipcMain.handle('preview:file', async (_e, filePath: string) => {
    const settings = db.getSettings();
    return getFilePreview(filePath, settings.excludedPatterns);
  });
  ipcMain.handle('graph:get', () => db.getKnowledgeGraph());

  // Windows File Location & OS Actions
  ipcMain.handle('os:openFile', async (_e, filePath: string) => {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: '路径不存在或磁盘未连接' };
    }
    const err = await shell.openPath(resolved);
    return err ? { ok: false, error: err } : { ok: true };
  });
  ipcMain.handle('os:showInFolder', async (_e, filePath: string) => {
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      const parent = path.dirname(resolved);
      if (fs.existsSync(parent)) {
        await shell.openPath(parent);
        return { ok: true };
      }
      return { ok: false, error: '路径不存在或磁盘未连接' };
    }
    shell.showItemInFolder(resolved);
    return { ok: true };
  });
  ipcMain.handle('os:openTerminal', async (_e, filePath: string) => {
    const resolved = path.resolve(filePath);
    let targetDir = resolved;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        targetDir = path.dirname(resolved);
      }
    } catch {
      targetDir = path.dirname(resolved);
    }
    if (!fs.existsSync(targetDir)) {
      return { ok: false, error: '目录不存在' };
    }
    try {
      spawn('cmd.exe', ['/c', 'start', 'powershell.exe', '-NoExit', '-Command', `Set-Location -LiteralPath '${targetDir.replace(/'/g, "''")}'`], {
        detached: true,
        stdio: 'ignore',
      }).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
  ipcMain.handle('os:copyPath', (_e, filePath: string) => {
    clipboard.writeText(path.resolve(filePath));
  });

  // Models
  ipcMain.handle('models:list', () => db.listModels());
  ipcMain.handle('models:save', (_e, model: Omit<AIModelConfig, 'id' | 'createdAt'> & { id?: number }) =>
    db.saveModel(model)
  );
  ipcMain.handle('models:delete', (_e, id: number) => db.deleteModel(id));
  ipcMain.handle('models:setActive', (_e, id: number) => db.setActiveModel(id));
  ipcMain.handle('models:test', async (_e, model: Partial<AIModelConfig>) =>
    aiService.testConnection(model)
  );

  // Chat & Workspace Agent
  ipcMain.handle('chat:listSessions', () => db.listChatSessions());
  ipcMain.handle('chat:getMessages', (_e, sessionId: string) => db.getChatMessages(sessionId));
  ipcMain.handle('chat:createSession', (_e, title?: string) => db.createChatSession(title));
  ipcMain.handle('chat:deleteSession', (_e, sessionId: string) => {
    aiService.cancelRun(sessionId);
    db.deleteChatSession(sessionId);
  });
  ipcMain.handle('chat:send', async (_e, sessionId: string, prompt: string, attachments?: ChatAttachment[]) =>
    aiService.runWorkspaceAgent(sessionId, prompt, attachments)
  );
  ipcMain.handle('chat:sendAsync', (_e, sessionId: string, prompt: string, attachments?: ChatAttachment[]) =>
    aiService.startAgentMessageAsync(sessionId, prompt, attachments)
  );
  ipcMain.handle('chat:pickAttachments', async () => {
    const picked = await dialog.showOpenDialog(mainWindow!, {
      title: '选择要发给 AI 助手的图片或文件（支持多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '图片与文档',
          extensions: [
            'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp',
            'md', 'txt', 'pdf', 'docx', 'xlsx', 'xls', 'csv', 'pptx',
            'json', 'yaml', 'yml', 'ts', 'tsx', 'js', 'jsx', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'html', 'css', 'sql', 'log',
          ],
        },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (picked.canceled || picked.filePaths.length === 0) return [];
    const results: ChatAttachment[] = [];
    for (const fp of picked.filePaths.slice(0, 8)) {
      const att = await buildChatAttachment(fp, db);
      if (att) results.push(att);
    }
    return results;
  });
  ipcMain.handle('chat:prepareAttachmentFromPath', async (_e, filePath: string) =>
    buildChatAttachment(filePath, db)
  );
  ipcMain.handle('chat:startFullDiskInventory', (_e, options?: { sessionId?: string; rescanDrives?: string[] }) =>
    aiService.startFullDiskAiAgent(options)
  );
  ipcMain.handle(
    'chat:resolveApproval',
    (_e, sessionId: string, approvalId: string, decision: ApprovalDecision) =>
      aiService.resolveApproval(sessionId, approvalId, decision)
  );
  ipcMain.handle('chat:getActiveRuns', () => aiService.getActiveRuns());
  ipcMain.handle('chat:cancelRun', (_e, sessionId: string) => aiService.cancelRun(sessionId));
  ipcMain.handle('chat:compactSession', (_e, sessionId: string) =>
    aiService.compactSession(sessionId)
  );
  ipcMain.handle('chat:editAndResend', (_e, sessionId: string, messageId: number, newPrompt: string) =>
    aiService.editAndResend(sessionId, messageId, newPrompt)
  );
  ipcMain.handle('chat:regenerate', (_e, sessionId: string, assistantMessageId: number) =>
    aiService.regenerateAssistantMessage(sessionId, assistantMessageId)
  );
  ipcMain.handle('memory:list', () => db.listAgentMemories());
  ipcMain.handle('memory:add', (_e, content: string, category?: string) =>
    db.addAgentMemory(content, category, 'user')
  );
  ipcMain.handle('memory:delete', (_e, id: number) => db.deleteAgentMemory(id));

  // External agent chat records
  ipcMain.handle('external:listAgents', () => externalChats.listAgents());
  ipcMain.handle('external:scan', () => externalChats.scan());
  ipcMain.handle('external:list', (_e, filter) => db.listExternalConversations(filter));
  ipcMain.handle('external:getMessages', (_e, id: number) => {
    const conversation = db.getExternalConversation(id);
    if (!conversation) return { conversation: null, messages: [] };
    return { conversation, messages: externalChats.readMessages(conversation) };
  });
  ipcMain.handle(
    'external:delete',
    (_e, id: number, options?: { deleteWorkFolder?: boolean; workFolder?: string }) =>
      externalChats.deleteConversation(id, options ?? {}, (target) => shell.trashItem(target))
  );
  ipcMain.handle('external:attach', (_e, conversationId: number, drawerId: number) => {
    db.attachConversationToDrawer(conversationId, drawerId);
    return db.getDrawer(drawerId);
  });
  ipcMain.handle('external:detach', (_e, conversationId: number, drawerId: number) => {
    db.detachConversationFromDrawer(conversationId, drawerId);
    return db.getDrawer(drawerId);
  });
  ipcMain.handle('external:drawerConversations', (_e, drawerId: number) =>
    db.listDrawerConversations(drawerId)
  );

  // Agent junk inventory under the Windows user profile
  ipcMain.handle('junk:scan', (_e, forceRefresh?: boolean) => junkInventory.scan(Boolean(forceRefresh)));
  ipcMain.handle('junk:clean', (_e, paths: string[]) =>
    junkInventory.clean(Array.isArray(paths) ? paths : [], (target) => shell.trashItem(target))
  );
  ipcMain.handle('chat:applyProposal', async (_e, messageId: number, proposalId: string) =>
    aiService.applyProposal(messageId, proposalId)
  );

  // Demo & Archive Export
  ipcMain.handle('workspace:seedSample', async () =>
    seedSampleWorkspace(app.getPath('userData'), db, scanner)
  );
  ipcMain.handle('workspace:exportJson', async () => {
    const picked = await dialog.showSaveDialog(mainWindow!, {
      title: '导出 Drawer 工作档案备份 (JSON)',
      defaultPath: `drawer-archive-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON 文件', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePath) return { ok: false };

    const dump = {
      exportedAt: new Date().toISOString(),
      app: 'Drawer',
      version: '1.0.0',
      roots: db.listRoots(),
      drawers: db.listDrawers(),
      settings: db.getSettings(),
    };
    fs.writeFileSync(picked.filePath, JSON.stringify(dump, null, 2), 'utf8');
    return { ok: true, filePath: picked.filePath };
  });
}

function shutdownCleanly(): void {
  if (isShuttingDown) return;
  isShuttingDown = true;
  try {
    if (externalScanTimer) clearInterval(externalScanTimer);
    externalScanTimer = null;
  } catch {
    // ignore
  }
  try {
    scanner?.cancelScan();
    scanner?.stopAllWatchers();
  } catch {
    // ignore
  }
  try {
    db?.close();
  } catch {
    // ignore
  }
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    try {
      app.setAppUserModelId('com.drawer.workspace');
      registerProtocol();

      const userDataDir = app.getPath('userData');
      db = new DrawerDatabase(userDataDir);
      scanner = new WorkspaceScanner(db);
      searchService = new HybridSearchService(db);
      discoveryService = new WorkDiscoveryService(db);
      aiService = new AIService(db, searchService, discoveryService, scanner);
      junkInventory = new JunkInventoryService(app.getPath('home'));
      externalChats = new ExternalChatService(db, (ev) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('external:scanProgress', ev);
        }
      });

      scanner.onProgress((ev) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('scan:progress', ev);
        }
      });

      aiService.onAgentProgress((state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:progress', state);
        }
      });

      registerIpcHandlers(db, scanner);
      createWindow();
      // Defer background file watchers slightly so the Windows UI window appears instantaneously
      setTimeout(() => {
        if (!isShuttingDown) scanner?.syncWatchers();
      }, 800).unref();

      // Discover agent conversations on startup (deferred so initial UI stays 100% silky)
      // and refresh every 30 minutes automatically.
      setTimeout(() => {
        if (!isShuttingDown) void externalChats.scan().catch(() => undefined);
      }, 5000).unref();
      externalScanTimer = setInterval(() => {
        if (!isShuttingDown) void externalChats.scan().catch(() => undefined);
      }, 30 * 60 * 1000);
      externalScanTimer.unref();
    } catch (err) {
      const errText = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      try {
        const logPath = path.join(app.getPath('userData'), 'startup-error.log');
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.writeFileSync(logPath, `[${new Date().toISOString()}]\n${errText}\n`, 'utf8');
      } catch {
        // ignore log write failure
      }
      dialog.showErrorBox(
        'Drawer 启动失败',
        `程序初始化时遇到错误：\n${err instanceof Error ? err.message : String(err)}\n\n如果后台仍有旧的 Drawer 进程运行，请在任务管理器结束后重试。`
      );
      shutdownCleanly();
      app.exit(1);
    }

    // Keep reference to pathToFileURL clean for potential future use
    void pathToFileURL;
  });
}

app.on('before-quit', () => {
  shutdownCleanly();
});

app.on('window-all-closed', () => {
  shutdownCleanly();
  if (process.platform !== 'darwin') {
    app.quit();
    // Guarantee no chokidar/watcher handle ever keeps a headless zombie Drawer.exe alive on Windows
    setTimeout(() => app.exit(0), 1200).unref();
  }
});
