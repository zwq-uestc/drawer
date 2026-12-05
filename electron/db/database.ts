import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AIModelConfig,
  AgentMemory,
  AppSettings,
  ChatMessage,
  ChatSession,
  DashboardStats,
  DrawerItem,
  DrawerStatus,
  DrawerTimelineEvent,
  ExternalConversation,
  FileCategory,
  IndexedFile,
  KnowledgeGraphData,
  NoDrawerMark,
  ProjectCandidate,
  StorageFootprint,
  TokenUsageStats,
  WatchedRoot,
  WorkDrawer,
  AgentTurnUsage,
} from '../../shared/types';
import {
  DEFAULT_EXCLUDED_DIRS,
  DEFAULT_SENSITIVE_PATTERNS,
  classifyFile,
} from '../services/extractor';
import {
  bufferToFloat32,
  buildFtsTokens,
  computeLocalEmbedding,
  float32ToBuffer,
} from '../services/vector';
import { classifyUnarchivedNoise } from '../services/archiveTriage';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'light',
  privacyMode: 'snippet',
  agentPermissionMode: 'auto_safe',
  agentCustomRules: '',
  maxSnippetChars: 1200,
  maxFileSizeMb: 25,
  excludedDirs: DEFAULT_EXCLUDED_DIRS,
  excludedPatterns: DEFAULT_SENSITIVE_PATTERNS,
  autoWatch: true,
  categories: ['软件开发', '办公文档', '商业项目', '设计创意', '个人研究'],
  // DeepSeek's current long-context model is 1M; the UI lets users adjust this
  // for smaller providers. Compact at 400k, leaving plenty of room for output.
  contextWindowTokens: 1_000_000,
  compactThresholdTokens: 400_000,
  reasoningEffort: 'high',
};

export function extractDrive(filePath: string): string {
  const m = filePath.match(/^([A-Za-z]:)/);
  return m ? m[1].toUpperCase() : '本地';
}

export function formatMonthLabel(tsMs: number): string {
  const d = new Date(tsMs || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}.${m}`;
}

export function formatIsoDate(tsMs: number): string {
  const d = new Date(tsMs || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class DrawerDatabase {
  public db: DatabaseSync;
  public readonly dbPath: string;
  private isScanning = false;
  private statCache = new Map<
    string,
    { exists: boolean; isDir: boolean; size: number; mtime: number; checkedAt: number }
  >();
  private unarchivedBreakdownCache: {
    total: number;
    work: number;
    noise: number;
    computedAt: number;
  } | null = null;

  public invalidateUnarchivedCache(): void {
    this.unarchivedBreakdownCache = null;
  }

  private getCachedStat(filePath: string, fallbackIsDir: boolean): {
    exists: boolean;
    isDir: boolean;
    size: number;
    mtime: number;
  } {
    const key = filePath.toLowerCase();
    const now = Date.now();
    const cached = this.statCache.get(key);
    if (cached && now - cached.checkedAt < 15000) {
      return cached;
    }
    let entry = { exists: false, isDir: fallbackIsDir, size: 0, mtime: 0, checkedAt: now };
    try {
      const st = fs.statSync(filePath);
      const isDir = st.isDirectory();
      entry = {
        exists: true,
        isDir,
        size: isDir ? 0 : st.size,
        mtime: st.mtimeMs,
        checkedAt: now,
      };
    } catch {
      // path missing or drive offline
    }
    if (this.statCache.size > 4000) this.statCache.clear();
    this.statCache.set(key, entry);
    return entry;
  }

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.dbPath = path.join(userDataDir, 'drawer.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  public close(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore
    }
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }

  public setScanning(flag: boolean): void {
    this.isScanning = flag;
  }

  public getScanning(): boolean {
    return this.isScanning;
  }

  private execSafePragma(sql: string): boolean {
    try {
      this.db.exec(sql);
      return true;
    } catch {
      return false;
    }
  }

  private initSchema(): void {
    // Set busy_timeout FIRST so Windows locks wait cleanly instead of throwing immediately
    this.execSafePragma('PRAGMA busy_timeout = 5000;');
    this.execSafePragma('PRAGMA foreign_keys = ON;');
    this.execSafePragma('PRAGMA cache_size = -4000;');
    this.execSafePragma('PRAGMA temp_store = MEMORY;');

    // Try WAL mode; if Windows antivirus/shm lock rejects WAL, fall back cleanly to DELETE mode
    if (!this.execSafePragma('PRAGMA journal_mode = WAL;')) {
      this.execSafePragma('PRAGMA journal_mode = DELETE;');
    }
    this.execSafePragma('PRAGMA synchronous = NORMAL;');
    this.execSafePragma('PRAGMA auto_vacuum = INCREMENTAL;');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS watched_roots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_scanned_at TEXT,
        file_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        dir_path TEXT NOT NULL,
        name TEXT NOT NULL,
        ext TEXT NOT NULL DEFAULT '',
        size INTEGER NOT NULL DEFAULT 0,
        mtime INTEGER NOT NULL DEFAULT 0,
        ctime INTEGER NOT NULL DEFAULT 0,
        is_dir INTEGER NOT NULL DEFAULT 0,
        file_type TEXT NOT NULL DEFAULT 'other',
        content_excerpt TEXT NOT NULL DEFAULT '',
        indexed_at TEXT NOT NULL,
        exists_flag INTEGER NOT NULL DEFAULT 1,
        root_id INTEGER REFERENCES watched_roots(id) ON DELETE CASCADE,
        scan_epoch INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_files_dir ON files(dir_path);
      CREATE INDEX IF NOT EXISTS idx_files_root ON files(root_id);
      CREATE INDEX IF NOT EXISTS idx_files_mtime ON files(mtime DESC);
      CREATE INDEX IF NOT EXISTS idx_files_type ON files(file_type);

      CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
        file_id UNINDEXED,
        name,
        path,
        content_tokens,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS file_vectors (
        file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
        model TEXT NOT NULL,
        dim INTEGER NOT NULL,
        vector BLOB NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS project_candidates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        drive TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'doc_folder',
        markers_json TEXT NOT NULL DEFAULT '[]',
        file_count INTEGER NOT NULL DEFAULT 0,
        sample_files_json TEXT NOT NULL DEFAULT '[]',
        snippet TEXT NOT NULL DEFAULT '',
        latest_mtime INTEGER NOT NULL DEFAULT 0,
        scanned_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_candidates_mtime ON project_candidates(latest_mtime DESC);

      CREATE TABLE IF NOT EXISTS drawers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '办公文档',
        description TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        color TEXT NOT NULL DEFAULT '#D69A43',
        status TEXT NOT NULL DEFAULT 'active',
        date_label TEXT NOT NULL DEFAULT '',
        is_ai_generated INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS drawer_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        drawer_id INTEGER NOT NULL REFERENCES drawers(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        display_name TEXT NOT NULL,
        item_type TEXT NOT NULL DEFAULT 'file',
        role TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        added_at TEXT NOT NULL,
        UNIQUE(drawer_id, file_path)
      );

      CREATE INDEX IF NOT EXISTS idx_drawer_items_drawer ON drawer_items(drawer_id);
      CREATE INDEX IF NOT EXISTS idx_drawer_items_path ON drawer_items(file_path);

      CREATE TABLE IF NOT EXISTS drawer_timeline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        drawer_id INTEGER NOT NULL REFERENCES drawers(id) ON DELETE CASCADE,
        event_date TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        source_path TEXT,
        event_type TEXT NOT NULL DEFAULT 'milestone'
      );

      CREATE INDEX IF NOT EXISTS idx_drawer_timeline_drawer ON drawer_timeline(drawer_id, event_date DESC);

      CREATE TABLE IF NOT EXISTS ai_models (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        base_url TEXT NOT NULL,
        api_key TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL,
        embedding_model TEXT NOT NULL DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        pi_transcript_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        thinking_text TEXT,
        parts_json TEXT,
        usage_json TEXT,
        is_compacted INTEGER NOT NULL DEFAULT 0,
        attachments_json TEXT,
        tool_traces_json TEXT,
        referenced_paths_json TEXT,
        proposals_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, id ASC);

      CREATE TABLE IF NOT EXISTS agent_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT '偏好',
        source TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS no_drawer_marks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL,
        path_lower TEXT NOT NULL UNIQUE,
        item_type TEXT NOT NULL DEFAULT 'file',
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_no_drawer_marks_created ON no_drawer_marks(created_at DESC);

      CREATE TABLE IF NOT EXISTS token_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT,
        model_id TEXT NOT NULL DEFAULT '',
        model_name TEXT NOT NULL DEFAULT '',
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        rounds INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_token_usage_created ON token_usage(created_at DESC);

      CREATE TABLE IF NOT EXISTS external_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        session_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        project_path TEXT NOT NULL DEFAULT '',
        source_path TEXT NOT NULL UNIQUE,
        source_format TEXT NOT NULL DEFAULT '',
        message_count INTEGER NOT NULL DEFAULT 0,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        file_mtime INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        scanned_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_external_conversations_agent ON external_conversations(agent_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_external_conversations_updated ON external_conversations(updated_at DESC);

      CREATE TABLE IF NOT EXISTS drawer_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        drawer_id INTEGER NOT NULL REFERENCES drawers(id) ON DELETE CASCADE,
        conversation_id INTEGER NOT NULL REFERENCES external_conversations(id) ON DELETE CASCADE,
        added_at TEXT NOT NULL,
        UNIQUE(drawer_id, conversation_id)
      );

      CREATE INDEX IF NOT EXISTS idx_drawer_conversations_drawer ON drawer_conversations(drawer_id);
      CREATE INDEX IF NOT EXISTS idx_drawer_conversations_conversation ON drawer_conversations(conversation_id);

      CREATE TABLE IF NOT EXISTS external_hidden_sources (
        source_path TEXT PRIMARY KEY,
        hidden_at TEXT NOT NULL
      );
    `);

    this.ensureMigrations();
    this.ensureDefaultSettings();
  }

  private ensureMigrations(): void {
    const cols = this.db.prepare('PRAGMA table_info(files)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'scan_epoch')) {
      this.db.exec('ALTER TABLE files ADD COLUMN scan_epoch INTEGER NOT NULL DEFAULT 0;');
    }
    const msgCols = this.db.prepare('PRAGMA table_info(chat_messages)').all() as Array<{ name: string }>;
    if (!msgCols.some((c) => c.name === 'thinking_text')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN thinking_text TEXT;');
    }
    if (!msgCols.some((c) => c.name === 'attachments_json')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN attachments_json TEXT;');
    }
    if (!msgCols.some((c) => c.name === 'parts_json')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN parts_json TEXT;');
    }
    if (!msgCols.some((c) => c.name === 'usage_json')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN usage_json TEXT;');
    }
    if (!msgCols.some((c) => c.name === 'is_compacted')) {
      this.db.exec('ALTER TABLE chat_messages ADD COLUMN is_compacted INTEGER NOT NULL DEFAULT 0;');
    }
    const sessCols = this.db.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
    if (!sessCols.some((c) => c.name === 'pi_transcript_json')) {
      this.db.exec('ALTER TABLE chat_sessions ADD COLUMN pi_transcript_json TEXT;');
    }
  }

  public beginTransaction(): void {
    this.db.exec('BEGIN IMMEDIATE');
  }

  public commitTransaction(): void {
    this.db.exec('COMMIT');
  }

  public rollbackTransaction(): void {
    try {
      this.db.exec('ROLLBACK');
    } catch {
      // ignore if not in transaction
    }
  }

  public checkpointWal(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA incremental_vacuum(200);');
    } catch {
      // ignore
    }
  }

  public getFootprint(): StorageFootprint {
    let dbSizeBytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        const st = fs.statSync(this.dbPath + suffix);
        dbSizeBytes += st.size;
      } catch {
        // file may not exist
      }
    }
    const candidateCount = (
      this.db.prepare('SELECT COUNT(*) as c FROM project_candidates').get() as { c: number }
    ).c;
    const indexedFileCount = (
      this.db.prepare('SELECT COUNT(*) as c FROM files WHERE exists_flag = 1 AND is_dir = 0').get() as { c: number }
    ).c;
    return {
      dbSizeBytes,
      memoryRssBytes: process.memoryUsage().rss,
      candidateCount,
      indexedFileCount,
    };
  }

  public compactDatabase(): StorageFootprint {
    try {
      // Remove stale deleted entries and shrink database file on disk
      this.db.exec('DELETE FROM files WHERE exists_flag = 0;');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      this.db.exec('VACUUM;');
    } catch {
      // ignore
    }
    return this.getFootprint();
  }

  public upsertProjectCandidate(input: Omit<ProjectCandidate, 'id' | 'scannedAt'>): void {
    const now = new Date().toISOString();
    const normalized = path.resolve(input.path);
    this.db
      .prepare(
        `INSERT INTO project_candidates (path, name, drive, kind, markers_json, file_count, sample_files_json, snippet, latest_mtime, scanned_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           name = excluded.name,
           drive = excluded.drive,
           kind = excluded.kind,
           markers_json = excluded.markers_json,
           file_count = excluded.file_count,
           sample_files_json = excluded.sample_files_json,
           snippet = excluded.snippet,
           latest_mtime = excluded.latest_mtime,
           scanned_at = excluded.scanned_at`
      )
      .run(
        normalized,
        input.name,
        input.drive,
        input.kind,
        JSON.stringify(input.markers.slice(0, 6)),
        input.fileCount,
        JSON.stringify(input.sampleFiles.slice(0, 6)),
        input.snippet.slice(0, 260),
        Math.floor(input.latestMtime || 0),
        now
      );
  }

  public listProjectCandidates(limit = 300): ProjectCandidate[] {
    const rows = this.db
      .prepare('SELECT * FROM project_candidates ORDER BY latest_mtime DESC, file_count DESC LIMIT ?')
      .all(limit) as Array<{
      id: number;
      path: string;
      name: string;
      drive: string;
      kind: string;
      markers_json: string;
      file_count: number;
      sample_files_json: string;
      snippet: string;
      latest_mtime: number;
      scanned_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      path: r.path,
      name: r.name,
      drive: r.drive,
      kind: (r.kind as ProjectCandidate['kind']) || 'doc_folder',
      markers: JSON.parse(r.markers_json || '[]'),
      fileCount: r.file_count,
      sampleFiles: JSON.parse(r.sample_files_json || '[]'),
      snippet: r.snippet,
      latestMtime: r.latest_mtime,
      scannedAt: r.scanned_at,
    }));
  }

  private ensureDefaultSettings(): void {
    const existing = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('app_settings');
    if (!existing) {
      this.db
        .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('app_settings', JSON.stringify(DEFAULT_SETTINGS));
    }
  }

  // ==================== Settings ====================

  public getSettings(): AppSettings {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('app_settings') as
      | { value: string }
      | undefined;
    if (!row) return { ...DEFAULT_SETTINGS };
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(row.value) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  public updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.getSettings(), ...patch };
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('app_settings', JSON.stringify(next));
    return next;
  }

  // ==================== Stats ====================

  public getDashboardStats(): DashboardStats {
    const drawerCount = (
      this.db.prepare("SELECT COUNT(*) as c FROM drawers WHERE status != 'archived'").get() as { c: number }
    ).c;
    const associatedFileCount = (
      this.db.prepare('SELECT COUNT(DISTINCT file_path) as c FROM drawer_items').get() as { c: number }
    ).c;
    const indexedFileCount = (
      this.db.prepare('SELECT COUNT(*) as c FROM files WHERE exists_flag = 1 AND is_dir = 0').get() as { c: number }
    ).c;
    const rootCount = (
      this.db.prepare('SELECT COUNT(*) as c FROM watched_roots WHERE enabled = 1').get() as { c: number }
    ).c;
    const lastScanned = (
      this.db.prepare('SELECT MAX(last_scanned_at) as ts FROM watched_roots').get() as { ts: string | null }
    ).ts;

    const unarchived = this.getUnarchivedBreakdown();

    return {
      drawerCount,
      associatedFileCount,
      indexedFileCount,
      unarchivedCount: unarchived.total,
      unarchivedWorkCount: unarchived.work,
      unarchivedNoiseCount: unarchived.noise,
      noDrawerCount: this.countNoDrawerMarks(),
      rootCount,
      indexStatus: this.isScanning ? 'scanning' : indexedFileCount > 0 ? 'ready' : 'idle',
      lastScannedAt: lastScanned,
    };
  }

  // ==================== Watched Roots ====================

  public listRoots(): WatchedRoot[] {
    const rows = this.db.prepare('SELECT * FROM watched_roots ORDER BY created_at DESC').all() as Array<{
      id: number;
      path: string;
      label: string;
      enabled: number;
      last_scanned_at: string | null;
      file_count: number;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      path: r.path,
      label: r.label,
      enabled: Boolean(r.enabled),
      lastScannedAt: r.last_scanned_at,
      fileCount: r.file_count,
      createdAt: r.created_at,
    }));
  }

  public addRoot(dirPath: string): WatchedRoot {
    const normalized = path.resolve(dirPath);
    const label = path.basename(normalized) || normalized;
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT id FROM watched_roots WHERE path = ?').get(normalized) as
      | { id: number }
      | undefined;

    if (!existing) {
      this.db
        .prepare(
          'INSERT INTO watched_roots (path, label, enabled, file_count, created_at) VALUES (?, ?, 1, 0, ?)'
        )
        .run(normalized, label, now);
    } else {
      this.db.prepare('UPDATE watched_roots SET enabled = 1 WHERE id = ?').run(existing.id);
    }

    const row = this.db.prepare('SELECT * FROM watched_roots WHERE path = ?').get(normalized) as {
      id: number;
      path: string;
      label: string;
      enabled: number;
      last_scanned_at: string | null;
      file_count: number;
      created_at: string;
    };
    return {
      id: row.id,
      path: row.path,
      label: row.label,
      enabled: Boolean(row.enabled),
      lastScannedAt: row.last_scanned_at,
      fileCount: row.file_count,
      createdAt: row.created_at,
    };
  }

  public removeRoot(rootId: number): void {
    const fileIds = this.db.prepare('SELECT id FROM files WHERE root_id = ?').all(rootId) as Array<{ id: number }>;
    const delFts = this.db.prepare('DELETE FROM files_fts WHERE file_id = ?');
    for (const row of fileIds) {
      delFts.run(row.id);
    }
    this.db.prepare('DELETE FROM watched_roots WHERE id = ?').run(rootId);
    this.invalidateUnarchivedCache();
  }

  public toggleRoot(rootId: number, enabled: boolean): void {
    this.db.prepare('UPDATE watched_roots SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, rootId);
  }

  public updateRootScanMeta(rootId: number): void {
    const count = (
      this.db
        .prepare('SELECT COUNT(*) as c FROM files WHERE root_id = ? AND exists_flag = 1 AND is_dir = 0')
        .get(rootId) as { c: number }
    ).c;
    this.db
      .prepare('UPDATE watched_roots SET last_scanned_at = ?, file_count = ? WHERE id = ?')
      .run(new Date().toISOString(), count, rootId);
  }

  // ==================== Indexed Files + FTS5 + Vectors ====================

  public getIndexedFileByPath(filePath: string): IndexedFile | null {
    const row = this.db.prepare('SELECT * FROM files WHERE path = ?').get(path.resolve(filePath)) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapFileRow(row) : null;
  }

  public upsertIndexedFile(input: {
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
    rootId: number | null;
    scanEpoch?: number;
    skipVector?: boolean;
    embedding?: { model: string; vector: Float32Array };
  }): number {
    this.invalidateUnarchivedCache();
    const normalized = path.resolve(input.path);
    const now = new Date().toISOString();
    // Cap stored excerpt to 2400 chars so SQLite stays tiny even with tens of thousands of files
    const compactExcerpt = input.contentExcerpt ? input.contentExcerpt.slice(0, 2400) : '';

    this.db
      .prepare(
        `INSERT INTO files (path, dir_path, name, ext, size, mtime, ctime, is_dir, file_type, content_excerpt, indexed_at, exists_flag, root_id, scan_epoch)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           dir_path = excluded.dir_path,
           name = excluded.name,
           ext = excluded.ext,
           size = excluded.size,
           mtime = excluded.mtime,
           ctime = excluded.ctime,
           is_dir = excluded.is_dir,
           file_type = excluded.file_type,
           content_excerpt = CASE WHEN excluded.content_excerpt != '' THEN excluded.content_excerpt ELSE files.content_excerpt END,
           indexed_at = excluded.indexed_at,
           exists_flag = 1,
           root_id = COALESCE(excluded.root_id, files.root_id),
           scan_epoch = excluded.scan_epoch`
      )
      .run(
        normalized,
        path.resolve(input.dirPath),
        input.name,
        input.ext,
        input.size,
        input.mtime,
        input.ctime,
        input.isDir ? 1 : 0,
        input.fileType,
        compactExcerpt,
        now,
        input.rootId,
        input.scanEpoch ?? 0
      );

    const row = this.db.prepare('SELECT id FROM files WHERE path = ?').get(normalized) as { id: number };
    const fileId = row.id;

    // Update FTS5 (compact tokens only)
    this.db.prepare('DELETE FROM files_fts WHERE file_id = ?').run(fileId);
    const combinedForFts = buildFtsTokens(
      `${input.name} ${path.basename(input.dirPath)} ${compactExcerpt.slice(0, 1200)}`
    );
    this.db
      .prepare('INSERT INTO files_fts (file_id, name, path, content_tokens) VALUES (?, ?, ?, ?)')
      .run(fileId, buildFtsTokens(input.name), normalized, combinedForFts);

    // Optional vector storage (skipped during lightweight full-disk scan to save ~1KB per file!)
    if (!input.skipVector) {
      const vec =
        input.embedding?.vector ??
        computeLocalEmbedding(
          `${input.name} ${input.name} ${path.basename(input.dirPath)} ${compactExcerpt.slice(0, 1500)}`
        );
      const modelName = input.embedding?.model ?? 'local-ngram-256';
      this.db
        .prepare(
          `INSERT INTO file_vectors (file_id, model, dim, vector, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(file_id) DO UPDATE SET
             model = excluded.model,
             dim = excluded.dim,
             vector = excluded.vector,
             updated_at = excluded.updated_at`
        )
        .run(fileId, modelName, vec.length, float32ToBuffer(vec), now);
    }

    return fileId;
  }

  public touchFileEpoch(filePath: string, scanEpoch: number): void {
    this.db
      .prepare('UPDATE files SET scan_epoch = ?, exists_flag = 1 WHERE path = ?')
      .run(scanEpoch, path.resolve(filePath));
  }

  public markStaleRootFilesByEpoch(rootId: number, scanEpoch: number): void {
    const stale = this.db
      .prepare('SELECT id FROM files WHERE root_id = ? AND exists_flag = 1 AND scan_epoch < ?')
      .all(rootId, scanEpoch) as Array<{ id: number }>;
    if (stale.length === 0) return;
    const delFts = this.db.prepare('DELETE FROM files_fts WHERE file_id = ?');
    for (const r of stale) delFts.run(r.id);
    this.db
      .prepare('UPDATE files SET exists_flag = 0 WHERE root_id = ? AND exists_flag = 1 AND scan_epoch < ?')
      .run(rootId, scanEpoch);
  }

  public markFileDeleted(filePath: string): void {
    const normalized = path.resolve(filePath);
    const row = this.db.prepare('SELECT id FROM files WHERE path = ?').get(normalized) as { id: number } | undefined;
    if (!row) return;
    this.db.prepare('UPDATE files SET exists_flag = 0 WHERE id = ?').run(row.id);
    this.db.prepare('DELETE FROM files_fts WHERE file_id = ?').run(row.id);
  }

  public markMissingRootFiles(rootId: number, seenPaths: Set<string>): void {
    const existing = this.db
      .prepare('SELECT id, path FROM files WHERE root_id = ? AND exists_flag = 1')
      .all(rootId) as Array<{ id: number; path: string }>;
    const upd = this.db.prepare('UPDATE files SET exists_flag = 0 WHERE id = ?');
    const delFts = this.db.prepare('DELETE FROM files_fts WHERE file_id = ?');
    for (const row of existing) {
      if (!seenPaths.has(row.path)) {
        upd.run(row.id);
        delFts.run(row.id);
      }
    }
  }

  /**
   * After a full-disk rescan, drop stale index rows whose path no longer exists
   * on any drive that was actually scanned. Offline drives are never touched.
   */
  public pruneMissingIndexedFiles(driveLetters: string[]): number {
    const wanted = new Set(driveLetters.map((d) => extractDrive(d)));
    if (wanted.size === 0) return 0;
    const rows = this.db
      .prepare('SELECT id, path FROM files WHERE exists_flag = 1')
      .all() as Array<{ id: number; path: string }>;
    const upd = this.db.prepare('UPDATE files SET exists_flag = 0 WHERE id = ?');
    const delFts = this.db.prepare('DELETE FROM files_fts WHERE file_id = ?');
    let pruned = 0;
    for (const row of rows) {
      if (!wanted.has(extractDrive(row.path))) continue;
      try {
        if (fs.existsSync(row.path)) continue;
      } catch {
        // Treat unreadable paths as missing so stale entries do not linger.
      }
      upd.run(row.id);
      delFts.run(row.id);
      pruned++;
    }
    if (pruned > 0) this.invalidateUnarchivedCache();
    return pruned;
  }

  /**
   * Remove drawer associations whose target path disappeared on a scanned
   * drive. The original files are never modified; only the virtual link goes.
   */
  public pruneMissingDrawerItems(driveLetters: string[]): number {
    const wanted = new Set(driveLetters.map((d) => extractDrive(d)));
    if (wanted.size === 0) return 0;
    const rows = this.db
      .prepare('SELECT id, file_path FROM drawer_items')
      .all() as Array<{ id: number; file_path: string }>;
    const del = this.db.prepare('DELETE FROM drawer_items WHERE id = ?');
    const delMark = this.db.prepare('DELETE FROM no_drawer_marks WHERE path_lower = ?');
    let pruned = 0;
    for (const row of rows) {
      if (!wanted.has(extractDrive(row.file_path))) continue;
      try {
        if (fs.existsSync(row.file_path)) continue;
      } catch {
        // ignore
      }
      del.run(row.id);
      delMark.run(row.file_path.toLowerCase());
      pruned++;
    }
    if (pruned > 0) this.invalidateUnarchivedCache();
    return pruned;
  }

  /**
   * Drop discovery candidates whose folder no longer exists on a drive that was
   * just scanned. Without this, a moved/renamed project keeps showing its old
   * address forever because project_candidates is a separate cache table.
   */
  public pruneMissingProjectCandidates(driveLetters: string[]): number {
    const wanted = new Set(driveLetters.map((d) => extractDrive(d)));
    if (wanted.size === 0) return 0;
    const rows = this.db
      .prepare('SELECT id, path FROM project_candidates')
      .all() as Array<{ id: number; path: string }>;
    const del = this.db.prepare('DELETE FROM project_candidates WHERE id = ?');
    let pruned = 0;
    for (const row of rows) {
      if (!wanted.has(extractDrive(row.path))) continue;
      try {
        if (fs.existsSync(row.path)) continue;
      } catch {
        // ignore
      }
      del.run(row.id);
      pruned++;
    }
    return pruned;
  }

  public getAllActiveFiles(limit = 5000): IndexedFile[] {
    const rows = this.db
      .prepare('SELECT * FROM files WHERE exists_flag = 1 ORDER BY mtime DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapFileRow(r));
  }

  public getAllFileVectors(limit = 3000): Array<{ fileId: number; model: string; vector: Float32Array }> {
    const rows = this.db
      .prepare(
        `SELECT fv.file_id, fv.model, fv.vector
         FROM file_vectors fv
         JOIN files f ON f.id = fv.file_id
         WHERE f.exists_flag = 1
         ORDER BY f.mtime DESC
         LIMIT ?`
      )
      .all(limit) as Array<{ file_id: number; model: string; vector: Uint8Array }>;

    return rows.map((r) => ({
      fileId: r.file_id,
      model: r.model,
      vector: bufferToFloat32(r.vector),
    }));
  }

  public getFilesByIds(ids: number[]): Map<number, IndexedFile> {
    const map = new Map<number, IndexedFile>();
    if (ids.length === 0) return map;
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(`SELECT * FROM files WHERE id IN (${placeholders})`)
      .all(...ids) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const f = this.mapFileRow(r);
      map.set(f.id, f);
    }
    return map;
  }

  public getDrawerMapForPaths(): Map<string, Array<{ id: number; name: string }>> {
    const rows = this.db
      .prepare(
        `SELECT di.file_path, di.item_type, d.id, d.name
         FROM drawer_items di
         JOIN drawers d ON d.id = di.drawer_id`
      )
      .all() as Array<{ file_path: string; item_type: string; id: number; name: string }>;

    const map = new Map<string, Array<{ id: number; name: string }>>();
    for (const r of rows) {
      const key = r.file_path.toLowerCase();
      const arr = map.get(key) ?? [];
      arr.push({ id: r.id, name: r.name });
      map.set(key, arr);
    }
    return map;
  }

  public getAssociatedFolderPaths(): Array<{ folderLower: string; drawerId: number; drawerName: string }> {
    const rows = this.db
      .prepare(
        `SELECT di.file_path, d.id, d.name
         FROM drawer_items di
         JOIN drawers d ON d.id = di.drawer_id
         WHERE di.item_type = 'folder'`
      )
      .all() as Array<{ file_path: string; id: number; name: string }>;

    return rows.map((r) => ({
      folderLower: r.file_path.toLowerCase().replace(/[\\/]$/, '') + path.sep,
      drawerId: r.id,
      drawerName: r.name,
    }));
  }

  public countUnarchivedFiles(): number {
    const allFiles = this.db
      .prepare('SELECT path FROM files WHERE exists_flag = 1 AND is_dir = 0')
      .all() as Array<{ path: string }>;
    const directMap = this.getDrawerMapForPaths();
    const folders = this.getAssociatedFolderPaths();
    const noDrawer = this.getNoDrawerMatcher();
    let count = 0;
    for (const f of allFiles) {
      const lower = f.path.toLowerCase();
      if (directMap.has(lower)) continue;
      if (folders.some((fld) => lower.startsWith(fld.folderLower))) continue;
      if (this.matchesNoDrawer(lower, noDrawer)) continue;
      count++;
    }
    return count;
  }

  public listUnarchivedFiles(limit = 100, offset = 0, query = ''): { total: number; items: IndexedFile[] } {
    // UI / legacy discovery entry points should only see real work files; the
    // raw, noise-inclusive list stays available through listUnarchivedFilesFiltered.
    const res = this.listUnarchivedFilesFiltered({ query, limit: 200000 });
    const work = res.items.filter((f) => !classifyUnarchivedNoise(f).noise);
    return { total: work.length, items: work.slice(offset, offset + limit) };
  }

  public getUnarchivedBreakdown(): { total: number; work: number; noise: number } {
    const now = Date.now();
    if (this.unarchivedBreakdownCache && now - this.unarchivedBreakdownCache.computedAt < 30000) {
      return {
        total: this.unarchivedBreakdownCache.total,
        work: this.unarchivedBreakdownCache.work,
        noise: this.unarchivedBreakdownCache.noise,
      };
    }
    // Lightweight column projection (no content_excerpt blobs, no ORDER BY sort!)
    const rows = this.db
      .prepare('SELECT path, name, file_type FROM files WHERE exists_flag = 1 AND is_dir = 0')
      .all() as Array<{ path: string; name: string; file_type: string }>;

    const directMap = this.getDrawerMapForPaths();
    const folders = this.getAssociatedFolderPaths();
    const noDrawer = this.getNoDrawerMatcher();

    let total = 0;
    let noise = 0;
    for (const r of rows) {
      const lower = r.path.toLowerCase();
      if (directMap.has(lower)) continue;
      if (folders.some((fld) => lower.startsWith(fld.folderLower))) continue;
      if (this.matchesNoDrawer(lower, noDrawer)) continue;
      total++;
      if (
        classifyUnarchivedNoise({
          path: r.path,
          name: r.name,
          fileType: (r.file_type as FileCategory) || 'other',
        }).noise
      ) {
        noise++;
      }
    }
    const result = { total, work: total - noise, noise };
    this.unarchivedBreakdownCache = { ...result, computedAt: now };
    return result;
  }

  public countUnarchivedWorkFiles(): number {
    return this.getUnarchivedBreakdown().work;
  }

  /**
   * One pass over the local index with optional query/extension/type/directory
   * filters. Powers the AI assistant's unarchived triage tools without touching
   * the disk. `allTotal` always reflects the full unarchived set before filters.
   */
  public listUnarchivedFilesFiltered(options: {
    query?: string;
    exts?: string[];
    fileTypes?: string[];
    dirPrefix?: string;
    limit?: number;
    offset?: number;
    sort?: 'recent' | 'name' | 'size';
  } = {}): { allTotal: number; matchedTotal: number; items: IndexedFile[] } {
    const q = (options.query ?? '').trim().toLowerCase();
    const extSet = new Set(
      (options.exts ?? [])
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
        .map((e) => (e.startsWith('.') ? e : `.${e}`))
    );
    const typeSet = new Set((options.fileTypes ?? []).map((t) => t.trim()).filter(Boolean));
    const dirPrefix = (options.dirPrefix ?? '').trim().toLowerCase().replace(/[\\/]+$/, '');
    const dirPrefixSep = dirPrefix ? `${dirPrefix}\\` : '';
    const limit = Math.max(0, Math.min(options.limit ?? 100, 200000));
    const offset = Math.max(0, options.offset ?? 0);
    const sort = options.sort ?? 'recent';

    const rows = this.db
      .prepare('SELECT * FROM files WHERE exists_flag = 1 AND is_dir = 0 ORDER BY mtime DESC')
      .all() as Array<Record<string, unknown>>;

    const directMap = this.getDrawerMapForPaths();
    const folders = this.getAssociatedFolderPaths();
    const noDrawer = this.getNoDrawerMatcher();

    const all: IndexedFile[] = [];
    for (const r of rows) {
      const f = this.mapFileRow(r);
      const lower = f.path.toLowerCase();
      if (directMap.has(lower)) continue;
      if (folders.some((fld) => lower.startsWith(fld.folderLower))) continue;
      if (this.matchesNoDrawer(lower, noDrawer)) continue;
      all.push(f);
    }

    let filtered = all;
    if (q || extSet.size > 0 || typeSet.size > 0 || dirPrefix) {
      filtered = all.filter((f) => {
        const lower = f.path.toLowerCase();
        if (q && !f.name.toLowerCase().includes(q) && !lower.includes(q)) return false;
        if (extSet.size > 0 && !extSet.has(f.ext.toLowerCase())) return false;
        if (typeSet.size > 0 && !typeSet.has(f.fileType)) return false;
        if (dirPrefix && lower !== dirPrefix && !lower.startsWith(dirPrefixSep)) return false;
        return true;
      });
    }

    if (sort === 'name') {
      filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    } else if (sort === 'size') {
      filtered = [...filtered].sort((a, b) => b.size - a.size);
    }

    return {
      allTotal: all.length,
      matchedTotal: filtered.length,
      items: filtered.slice(offset, offset + limit),
    };
  }

  // ==================== "None" bucket (unfiled / no drawer) ====================

  public getNoDrawerMatcher(): { direct: Set<string>; folders: string[] } {
    const rows = this.db
      .prepare('SELECT path_lower, item_type FROM no_drawer_marks')
      .all() as Array<{ path_lower: string; item_type: string }>;
    const direct = new Set<string>();
    const folders: string[] = [];
    for (const r of rows) {
      const lower = String(r.path_lower || '').replace(/[\\/]+$/, '');
      if (!lower) continue;
      if (r.item_type === 'folder') folders.push(lower);
      else direct.add(lower);
    }
    return { direct, folders };
  }

  public matchesNoDrawer(
    lowerPath: string,
    matcher?: { direct: Set<string>; folders: string[] }
  ): boolean {
    const m = matcher ?? this.getNoDrawerMatcher();
    if (m.direct.has(lowerPath)) return true;
    return m.folders.some(
      (folder) => lowerPath === folder || lowerPath.startsWith(`${folder}${path.sep}`)
    );
  }

  public markPathsAsNoDrawer(
    items: Array<{ filePath: string; itemType?: 'file' | 'folder' }>,
    note = ''
  ): number {
    const stmt = this.db.prepare(
      `INSERT INTO no_drawer_marks (path, path_lower, item_type, note, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path_lower) DO UPDATE SET
         path = excluded.path,
         item_type = excluded.item_type,
         note = excluded.note,
         created_at = excluded.created_at`
    );
    const now = new Date().toISOString();
    let marked = 0;
    for (const item of items) {
      if (!item?.filePath?.trim()) continue;
      const normalized = path.resolve(item.filePath.trim());
      let itemType: 'file' | 'folder' = item.itemType === 'folder' ? 'folder' : 'file';
      try {
        if (fs.statSync(normalized).isDirectory()) itemType = 'folder';
      } catch {
        // Offline paths keep the declared type.
      }
      stmt.run(normalized, normalized.toLowerCase(), itemType, note.trim(), now);
      marked++;
    }
    if (marked > 0) this.invalidateUnarchivedCache();
    return marked;
  }

  public listNoDrawerMarks(
    limit = 50,
    offset = 0,
    query = ''
  ): { total: number; items: NoDrawerMark[] } {
    const rows = this.db
      .prepare('SELECT * FROM no_drawer_marks ORDER BY id DESC')
      .all() as Array<{
      id: number;
      path: string;
      item_type: string;
      note: string;
      created_at: string;
    }>;
    const q = query.trim().toLowerCase();
    const filtered = q
      ? rows.filter(
          (r) => r.path.toLowerCase().includes(q) || r.note.toLowerCase().includes(q)
        )
      : rows;
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 10_000);
    const safeOffset = Math.max(Number(offset) || 0, 0);
    return {
      total: filtered.length,
      items: filtered.slice(safeOffset, safeOffset + safeLimit).map((r) => ({
        id: r.id,
        path: r.path,
        itemType: r.item_type === 'folder' ? 'folder' : 'file',
        note: r.note,
        createdAt: r.created_at,
      })),
    };
  }

  public unmarkNoDrawer(filePath: string): void {
    this.db
      .prepare('DELETE FROM no_drawer_marks WHERE path_lower = ?')
      .run(path.resolve(filePath).toLowerCase());
    this.invalidateUnarchivedCache();
  }

  public countNoDrawerMarks(): number {
    return (
      this.db.prepare('SELECT COUNT(*) as c FROM no_drawer_marks').get() as { c: number }
    ).c;
  }

  // ==================== Token usage (agent turns) ====================

  public recordTokenUsage(sessionId: string, usage: AgentTurnUsage): void {
    const prompt = Math.max(0, Math.round(usage.promptTokens || 0));
    const cacheRead = Math.max(0, Math.round(usage.cacheReadTokens || 0));
    const cacheWrite = Math.max(0, Math.round(usage.cacheWriteTokens || 0));
    const cacheMiss = Math.max(
      0,
      Math.round(usage.cacheMissTokens ?? prompt - cacheRead - cacheWrite)
    );
    const completion = Math.max(0, Math.round(usage.completionTokens || 0));
    const total = Math.max(0, Math.round(usage.totalTokens || prompt + completion));
    this.db
      .prepare(
        `INSERT INTO token_usage
          (session_id, model_id, model_name, prompt_tokens, cache_read_tokens, cache_miss_tokens, cache_write_tokens, completion_tokens, total_tokens, rounds, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        usage.modelId || '',
        usage.modelName || '',
        prompt,
        cacheRead,
        cacheMiss,
        cacheWrite,
        completion,
        total,
        Math.max(0, Math.round(usage.rounds || 0)),
        Math.max(0, Math.round(usage.durationMs || 0)),
        new Date().toISOString()
      );
  }

  public getTokenUsageStats(): TokenUsageStats {
    const row = this.db
      .prepare(
        `SELECT
           COUNT(*) as calls,
           COALESCE(SUM(prompt_tokens), 0) as prompt_tokens,
           COALESCE(SUM(cache_read_tokens), 0) as cache_read_tokens,
           COALESCE(SUM(cache_miss_tokens), 0) as cache_miss_tokens,
           COALESCE(SUM(cache_write_tokens), 0) as cache_write_tokens,
           COALESCE(SUM(completion_tokens), 0) as completion_tokens,
           COALESCE(SUM(total_tokens), 0) as total_tokens
         FROM token_usage`
      )
      .get() as {
      calls: number;
      prompt_tokens: number;
      cache_read_tokens: number;
      cache_miss_tokens: number;
      cache_write_tokens: number;
      completion_tokens: number;
      total_tokens: number;
    };
    const promptTokens = Number(row.prompt_tokens) || 0;
    const cacheReadTokens = Number(row.cache_read_tokens) || 0;
    return {
      calls: Number(row.calls) || 0,
      promptTokens,
      cacheReadTokens,
      cacheMissTokens: Number(row.cache_miss_tokens) || 0,
      cacheWriteTokens: Number(row.cache_write_tokens) || 0,
      completionTokens: Number(row.completion_tokens) || 0,
      totalTokens: Number(row.total_tokens) || 0,
      cacheHitRate: promptTokens > 0 ? cacheReadTokens / promptTokens : 0,
    };
  }

  // ==================== External agent conversations ====================

  private mapExternalConversation(
    r: Record<string, unknown>,
    links?: Map<number, Array<{ id: number; name: string }>>
  ): ExternalConversation {
    const id = Number(r.id);
    const attached = links?.get(id) ?? [];
    return {
      id,
      agentId: String(r.agent_id ?? ''),
      agentName: String(r.agent_name ?? ''),
      sessionId: String(r.session_id ?? ''),
      title: String(r.title ?? ''),
      projectPath: String(r.project_path ?? ''),
      sourcePath: String(r.source_path ?? ''),
      sourceFormat: String(r.source_format ?? ''),
      messageCount: Number(r.message_count ?? 0),
      sizeBytes: Number(r.size_bytes ?? 0),
      fileMtime: Number(r.file_mtime ?? 0),
      createdAt: String(r.created_at ?? ''),
      updatedAt: String(r.updated_at ?? ''),
      attachedDrawerIds: attached.map((x) => x.id),
      attachedDrawerNames: attached.map((x) => x.name),
    };
  }

  private getConversationDrawerLinks(): Map<number, Array<{ id: number; name: string }>> {
    const rows = this.db
      .prepare(
        `SELECT dc.conversation_id, d.id, d.name
         FROM drawer_conversations dc
         JOIN drawers d ON d.id = dc.drawer_id
         ORDER BY d.name COLLATE NOCASE`
      )
      .all() as Array<{ conversation_id: number; id: number; name: string }>;
    const map = new Map<number, Array<{ id: number; name: string }>>();
    for (const r of rows) {
      const arr = map.get(r.conversation_id) ?? [];
      arr.push({ id: r.id, name: r.name });
      map.set(r.conversation_id, arr);
    }
    return map;
  }

  public upsertExternalConversation(input: {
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
  }): { id: number; inserted: boolean } {
    const existing = this.db
      .prepare('SELECT id FROM external_conversations WHERE source_path = ?')
      .get(input.sourcePath) as { id: number } | undefined;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO external_conversations
          (agent_id, agent_name, session_id, title, project_path, source_path, source_format, message_count, size_bytes, file_mtime, created_at, updated_at, scanned_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source_path) DO UPDATE SET
           agent_id = excluded.agent_id,
           agent_name = excluded.agent_name,
           session_id = excluded.session_id,
           title = CASE WHEN excluded.title != '' THEN excluded.title ELSE external_conversations.title END,
           project_path = CASE WHEN excluded.project_path != '' THEN excluded.project_path ELSE external_conversations.project_path END,
           source_format = excluded.source_format,
           message_count = CASE WHEN excluded.message_count > 0 THEN excluded.message_count ELSE external_conversations.message_count END,
           size_bytes = excluded.size_bytes,
           file_mtime = excluded.file_mtime,
           created_at = CASE WHEN excluded.created_at != '' THEN excluded.created_at ELSE external_conversations.created_at END,
           updated_at = excluded.updated_at,
           scanned_at = excluded.scanned_at`
      )
      .run(
        input.agentId,
        input.agentName,
        input.sessionId,
        input.title,
        input.projectPath,
        input.sourcePath,
        input.sourceFormat,
        Math.max(0, Math.round(input.messageCount || 0)),
        Math.max(0, Math.round(input.sizeBytes || 0)),
        Math.max(0, Math.round(input.fileMtime || 0)),
        input.createdAt || now,
        input.updatedAt || now,
        now
      );
    const row = this.db
      .prepare('SELECT id FROM external_conversations WHERE source_path = ?')
      .get(input.sourcePath) as { id: number };
    return { id: row.id, inserted: !existing };
  }

  public listExternalConversations(filter?: {
    agentId?: string;
    query?: string;
    drawerId?: number;
    limit?: number;
  }): ExternalConversation[] {
    const params: Array<string | number> = [];
    let sql = 'SELECT ec.* FROM external_conversations ec';
    const where: string[] = [];
    if (filter?.agentId) {
      where.push('ec.agent_id = ?');
      params.push(filter.agentId);
    }
    if (filter?.drawerId != null) {
      sql += ' JOIN drawer_conversations dc ON dc.conversation_id = ec.id';
      where.push('dc.drawer_id = ?');
      params.push(filter.drawerId);
    }
    if (filter?.query?.trim()) {
      where.push('(ec.title LIKE ? OR ec.project_path LIKE ? OR ec.agent_name LIKE ?)');
      const q = `%${filter.query.trim()}%`;
      params.push(q, q, q);
    }
    if (where.length > 0) sql += ` WHERE ${where.join(' AND ')}`;
    sql += ' ORDER BY ec.updated_at DESC, ec.id DESC LIMIT ?';
    params.push(Math.min(Math.max(Number(filter?.limit) || 500, 1), 5000));

    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    const links = this.getConversationDrawerLinks();
    return rows.map((r) => this.mapExternalConversation(r, links));
  }

  public getExternalConversation(id: number): ExternalConversation | null {
    const row = this.db
      .prepare('SELECT * FROM external_conversations WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapExternalConversation(row, this.getConversationDrawerLinks());
  }

  public getExternalConversationBySource(sourcePath: string): ExternalConversation | null {
    const row = this.db
      .prepare('SELECT * FROM external_conversations WHERE source_path = ?')
      .get(sourcePath) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapExternalConversation(row, this.getConversationDrawerLinks());
  }

  public deleteExternalConversationRecord(id: number): void {
    this.db.prepare('DELETE FROM external_conversations WHERE id = ?').run(id);
  }

  public hideExternalSource(sourcePath: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO external_hidden_sources (source_path, hidden_at) VALUES (?, ?)')
      .run(sourcePath, new Date().toISOString());
  }

  public getExternalHiddenSources(): Set<string> {
    const rows = this.db
      .prepare('SELECT source_path FROM external_hidden_sources')
      .all() as Array<{ source_path: string }>;
    return new Set(rows.map((row) => row.source_path));
  }

  /**
   * Remove cached chat records for an agent whose local data directory no
   * longer exists (uninstalled/removed). Without this, the Agent rail keeps
   * showing old counts and clicking them yields empty messages.
   */
  public removeExternalConversationsForUnavailableAgents(availableAgentIds: Set<string>): number {
    const rows = this.db
      .prepare('SELECT id, agent_id FROM external_conversations')
      .all() as Array<{ id: number; agent_id: string }>;
    const del = this.db.prepare('DELETE FROM external_conversations WHERE id = ?');
    let removed = 0;
    for (const row of rows) {
      if (availableAgentIds.has(row.agent_id)) continue;
      del.run(row.id);
      removed++;
    }
    return removed;
  }

  public removeExternalConversationsNotIn(
    sourcePaths: Set<string>,
    scannedAgentIds?: Set<string>
  ): number {
    const rows = this.db
      .prepare('SELECT id, source_path, agent_id FROM external_conversations')
      .all() as Array<{ id: number; source_path: string; agent_id: string }>;
    const del = this.db.prepare('DELETE FROM external_conversations WHERE id = ?');
    let removed = 0;
    for (const row of rows) {
      if (scannedAgentIds && !scannedAgentIds.has(row.agent_id)) continue;
      if (!sourcePaths.has(row.source_path)) {
        del.run(row.id);
        removed++;
      }
    }
    return removed;
  }

  public getExternalAgentCounts(): Map<
    string,
    { count: number; readableCount: number; indexOnlyCount: number; lastUpdatedAt: string | null }
  > {
    const rows = this.db
      .prepare(
        `SELECT agent_id, COUNT(*) as c, MAX(updated_at) as last,
                SUM(CASE WHEN source_format IN ('codex-thread-sqlite', 'workbuddy-sqlite') THEN 1 ELSE 0 END) as index_only
         FROM external_conversations GROUP BY agent_id`
      )
      .all() as Array<{ agent_id: string; c: number; last: string | null; index_only: number }>;
    const map = new Map<
      string,
      { count: number; readableCount: number; indexOnlyCount: number; lastUpdatedAt: string | null }
    >();
    for (const r of rows) {
      const count = Number(r.c) || 0;
      const indexOnlyCount = Number(r.index_only) || 0;
      map.set(r.agent_id, {
        count,
        readableCount: Math.max(0, count - indexOnlyCount),
        indexOnlyCount,
        lastUpdatedAt: r.last,
      });
    }
    return map;
  }

  public attachConversationToDrawer(conversationId: number, drawerId: number): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO drawer_conversations (drawer_id, conversation_id, added_at)
         VALUES (?, ?, ?)`
      )
      .run(drawerId, conversationId, new Date().toISOString());
    this.db.prepare('UPDATE drawers SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), drawerId);
  }

  public detachConversationFromDrawer(conversationId: number, drawerId: number): void {
    this.db
      .prepare('DELETE FROM drawer_conversations WHERE conversation_id = ? AND drawer_id = ?')
      .run(conversationId, drawerId);
    this.db.prepare('UPDATE drawers SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), drawerId);
  }

  public listDrawerConversations(drawerId: number): ExternalConversation[] {
    return this.listExternalConversations({ drawerId, limit: 5000 });
  }

  public setExternalChatLastScan(timestamp: string): void {
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('external_chat_last_scan', timestamp);
  }

  public getExternalChatLastScan(): string | null {
    const explicit = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('external_chat_last_scan') as { value: string } | undefined;
    if (explicit?.value) return explicit.value;
    // Backward compatibility for databases created before the explicit scan
    // timestamp existed.
    const row = this.db
      .prepare('SELECT MAX(scanned_at) as ts FROM external_conversations')
      .get() as { ts: string | null } | undefined;
    return row?.ts ?? null;
  }

  private mapFileRow(r: Record<string, unknown>): IndexedFile {
    return {
      id: Number(r.id),
      path: String(r.path),
      dirPath: String(r.dir_path),
      name: String(r.name),
      ext: String(r.ext ?? ''),
      size: Number(r.size ?? 0),
      mtime: Number(r.mtime ?? 0),
      ctime: Number(r.ctime ?? 0),
      isDir: Boolean(r.is_dir),
      fileType: (r.file_type as FileCategory) || 'other',
      contentExcerpt: String(r.content_excerpt ?? ''),
      indexedAt: String(r.indexed_at ?? ''),
      existsFlag: Boolean(r.exists_flag),
      rootId: r.root_id == null ? null : Number(r.root_id),
    };
  }

  // ==================== Drawers (Virtual Drawers / Work Archives) ====================

  public listDrawers(filter?: { category?: string; query?: string; status?: string }): WorkDrawer[] {
    const rows = this.db
      .prepare('SELECT * FROM drawers ORDER BY updated_at DESC, id DESC')
      .all() as Array<Record<string, unknown>>;

    // Batch-load all drawer_items and drawer_timeline in 2 queries instead of 1 + 2*N queries!
    const allRawItems = this.db
      .prepare('SELECT * FROM drawer_items ORDER BY added_at DESC, id ASC')
      .all() as Array<{
      id: number;
      drawer_id: number;
      file_path: string;
      display_name: string;
      item_type: string;
      role: string;
      note: string;
      added_at: string;
    }>;
    const itemsByDrawer = new Map<number, typeof allRawItems>();
    for (const it of allRawItems) {
      const arr = itemsByDrawer.get(it.drawer_id) ?? [];
      arr.push(it);
      itemsByDrawer.set(it.drawer_id, arr);
    }

    const allManualEvents = this.db
      .prepare('SELECT * FROM drawer_timeline ORDER BY event_date DESC, id DESC')
      .all() as Array<{
      id: number;
      drawer_id: number;
      event_date: string;
      title: string;
      detail: string;
      source_path: string | null;
      event_type: string;
    }>;
    const eventsByDrawer = new Map<number, typeof allManualEvents>();
    for (const ev of allManualEvents) {
      const arr = eventsByDrawer.get(ev.drawer_id) ?? [];
      arr.push(ev);
      eventsByDrawer.set(ev.drawer_id, arr);
    }

    const q = filter?.query?.trim().toLowerCase() ?? '';
    const cat = filter?.category?.trim() ?? '';
    const status = filter?.status?.trim() ?? '';

    const result: WorkDrawer[] = [];
    for (const r of rows) {
      const id = Number(r.id);
      const drawer = this.hydrateDrawer(r, true, itemsByDrawer.get(id) ?? [], eventsByDrawer.get(id) ?? []);
      if (cat && cat !== '全部工作' && drawer.category !== cat) continue;
      if (status && status !== 'all' && drawer.status !== status) continue;
      if (q) {
        const hay = [
          drawer.name,
          drawer.category,
          drawer.description,
          drawer.summary,
          drawer.tags.join(' '),
          ...(drawer.items?.map((i) => `${i.displayName} ${i.filePath}`) ?? []),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      result.push(drawer);
    }
    return result;
  }

  public getDrawer(id: number): WorkDrawer | null {
    const row = this.db.prepare('SELECT * FROM drawers WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return this.hydrateDrawer(row, true);
  }

  private hydrateDrawer(
    row: Record<string, unknown>,
    includeDetails: boolean,
    preloadedItems?: Array<{
      id: number;
      drawer_id: number;
      file_path: string;
      display_name: string;
      item_type: string;
      role: string;
      note: string;
      added_at: string;
    }>,
    preloadedEvents?: Array<{
      id: number;
      drawer_id: number;
      event_date: string;
      title: string;
      detail: string;
      source_path: string | null;
      event_type: string;
    }>
  ): WorkDrawer {
    const id = Number(row.id);
    const rawItems =
      preloadedItems ??
      (this.db
        .prepare('SELECT * FROM drawer_items WHERE drawer_id = ? ORDER BY added_at DESC, id ASC')
        .all(id) as Array<{
        id: number;
        drawer_id: number;
        file_path: string;
        display_name: string;
        item_type: string;
        role: string;
        note: string;
        added_at: string;
      }>);

    const drivesSet = new Set<string>();
    const items: DrawerItem[] = rawItems.map((it) => {
      const drive = extractDrive(it.file_path);
      drivesSet.add(drive);
      const st = this.getCachedStat(it.file_path, it.item_type === 'folder');
      const ext = st.isDir ? '' : path.extname(it.file_path).toLowerCase();
      return {
        id: it.id,
        drawerId: it.drawer_id,
        filePath: it.file_path,
        displayName: it.display_name,
        itemType: st.isDir ? 'folder' : 'file',
        role: it.role,
        note: it.note,
        addedAt: it.added_at,
        existsFlag: st.exists,
        drive,
        ext,
        size: st.size,
        mtime: st.mtime,
        fileType: classifyFile(it.file_path, st.isDir),
      };
    });

    let timeline: DrawerTimelineEvent[] | undefined;
    if (includeDetails) {
      const manualEvents =
        preloadedEvents ??
        (this.db
          .prepare('SELECT * FROM drawer_timeline WHERE drawer_id = ? ORDER BY event_date DESC, id DESC')
          .all(id) as Array<{
          id: number;
          drawer_id: number;
          event_date: string;
          title: string;
          detail: string;
          source_path: string | null;
          event_type: string;
        }>);

      const mappedManual: DrawerTimelineEvent[] = manualEvents.map((e) => ({
        id: e.id,
        drawerId: e.drawer_id,
        eventDate: e.event_date,
        title: e.title,
        detail: e.detail,
        sourcePath: e.source_path,
        eventType: (e.event_type as DrawerTimelineEvent['eventType']) || 'milestone',
      }));

      // Synthesize timeline events from associated files' modification dates if not already logged
      const existingSourceDates = new Set(
        mappedManual.map((e) => `${e.sourcePath ?? ''}|${e.eventDate}`)
      );
      const derived: DrawerTimelineEvent[] = [];
      let virtualId = -1;
      for (const it of items) {
        if (!it.mtime) continue;
        const dStr = formatIsoDate(it.mtime);
        if (existingSourceDates.has(`${it.filePath}|${dStr}`)) continue;
        derived.push({
          id: virtualId--,
          drawerId: id,
          eventDate: dStr,
          title: `更新了 ${it.displayName}`,
          detail: `${it.drive} · ${path.dirname(it.filePath)}`,
          sourcePath: it.filePath,
          eventType: 'modified',
        });
      }

      timeline = [...mappedManual, ...derived]
        .sort((a, b) => b.eventDate.localeCompare(a.eventDate))
        .slice(0, 30);
    }

    let tags: string[] = [];
    try {
      tags = JSON.parse(String(row.tags_json ?? '[]'));
    } catch {
      tags = [];
    }

    return {
      id,
      name: String(row.name),
      category: String(row.category),
      description: String(row.description ?? ''),
      summary: String(row.summary ?? ''),
      tags: Array.isArray(tags) ? tags : [],
      color: String(row.color ?? '#D69A43'),
      status: (row.status as DrawerStatus) || 'active',
      dateLabel: String(row.date_label ?? ''),
      isAiGenerated: Boolean(row.is_ai_generated),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      itemCount: items.length,
      drives: Array.from(drivesSet),
      items: includeDetails ? items : undefined,
      timeline,
    };
  }

  public createDrawer(input: {
    name: string;
    category: string;
    description?: string;
    summary?: string;
    tags?: string[];
    color?: string;
    dateLabel?: string;
    isAiGenerated?: boolean;
    items?: { filePath: string; displayName?: string; itemType?: 'file' | 'folder'; role?: string; note?: string }[];
  }): WorkDrawer {
    const now = new Date().toISOString();
    const dateLabel = input.dateLabel || formatMonthLabel(Date.now());
    const info = this.db
      .prepare(
        `INSERT INTO drawers (name, category, description, summary, tags_json, color, status, date_label, is_ai_generated, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
      )
      .run(
        input.name.trim(),
        input.category.trim() || '办公文档',
        (input.description ?? '').trim(),
        (input.summary ?? input.description ?? '').trim(),
        JSON.stringify(input.tags ?? []),
        input.color || '#D69A43',
        dateLabel,
        input.isAiGenerated ? 1 : 0,
        now,
        now
      );

    const drawerId = Number(info.lastInsertRowid);

    this.db
      .prepare(
        `INSERT INTO drawer_timeline (drawer_id, event_date, title, detail, event_type)
         VALUES (?, ?, ?, ?, 'created')`
      )
      .run(
        drawerId,
        formatIsoDate(Date.now()),
        '建立工作抽屉档案',
        input.isAiGenerated ? '由 Drawer 智能发现自动归档' : '手动创建工作抽屉'
      );

    if (input.items && input.items.length > 0) {
      this.addItemsToDrawer(drawerId, input.items);
    }

    return this.getDrawer(drawerId)!;
  }

  public updateDrawer(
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
  ): WorkDrawer | null {
    const existing = this.getDrawer(id);
    if (!existing) return null;

    this.db
      .prepare(
        `UPDATE drawers SET
           name = ?,
           category = ?,
           description = ?,
           summary = ?,
           tags_json = ?,
           color = ?,
           status = ?,
           date_label = ?,
           updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? existing.name,
        patch.category ?? existing.category,
        patch.description ?? existing.description,
        patch.summary ?? existing.summary,
        JSON.stringify(patch.tags ?? existing.tags),
        patch.color ?? existing.color,
        patch.status ?? existing.status,
        patch.dateLabel ?? existing.dateLabel,
        new Date().toISOString(),
        id
      );

    return this.getDrawer(id);
  }

  public deleteDrawer(id: number): void {
    this.db.prepare('DELETE FROM drawers WHERE id = ?').run(id);
    this.invalidateUnarchivedCache();
  }

  public addItemsToDrawer(
    drawerId: number,
    items: { filePath: string; displayName?: string; itemType?: 'file' | 'folder'; role?: string; note?: string }[]
  ): WorkDrawer | null {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO drawer_items (drawer_id, file_path, display_name, item_type, role, note, added_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    let latestMtime = 0;
    for (const item of items) {
      const normalized = path.resolve(item.filePath);
      let itemType: 'file' | 'folder' = item.itemType ?? 'file';
      try {
        const st = fs.statSync(normalized);
        itemType = st.isDirectory() ? 'folder' : 'file';
        if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
      } catch {
        // Keep passed itemType if path is currently offline
      }
      const displayName = item.displayName?.trim() || path.basename(normalized) || normalized;
      this.db
        .prepare('DELETE FROM no_drawer_marks WHERE path_lower = ?')
        .run(normalized.toLowerCase());
      stmt.run(drawerId, normalized, displayName, itemType, item.role ?? '', item.note ?? '', now);
    }

    if (latestMtime > 0) {
      this.db
        .prepare('UPDATE drawers SET updated_at = ?, date_label = CASE WHEN date_label = \'\' THEN ? ELSE date_label END WHERE id = ?')
        .run(now, formatMonthLabel(latestMtime), drawerId);
    } else {
      this.db.prepare('UPDATE drawers SET updated_at = ? WHERE id = ?').run(now, drawerId);
    }

    this.invalidateUnarchivedCache();
    return this.getDrawer(drawerId);
  }

  public removeItemFromDrawer(drawerId: number, itemId: number): void {
    this.db.prepare('DELETE FROM drawer_items WHERE drawer_id = ? AND id = ?').run(drawerId, itemId);
    this.db.prepare('UPDATE drawers SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), drawerId);
    this.invalidateUnarchivedCache();
  }

  public mergeDrawers(sourceId: number, targetId: number): WorkDrawer | null {
    if (sourceId === targetId) return this.getDrawer(targetId);
    const src = this.getDrawer(sourceId);
    const dst = this.getDrawer(targetId);
    if (!src || !dst) return null;

    const srcItems = src.items ?? [];
    this.addItemsToDrawer(
      targetId,
      srcItems.map((it) => ({
        filePath: it.filePath,
        displayName: it.displayName,
        itemType: it.itemType,
        role: it.role,
        note: it.note,
      }))
    );

    const mergedTags = Array.from(new Set([...dst.tags, ...src.tags]));
    const mergedDesc = dst.description
      ? src.description && !dst.description.includes(src.description)
        ? `${dst.description}\n${src.description}`
        : dst.description
      : src.description;

    this.updateDrawer(targetId, { tags: mergedTags, description: mergedDesc });
    this.addTimelineEvent(targetId, {
      eventDate: formatIsoDate(Date.now()),
      title: `合并了工作抽屉「${src.name}」`,
      detail: `并入 ${srcItems.length} 个关联文件/目录`,
      eventType: 'milestone',
    });
    this.deleteDrawer(sourceId);

    return this.getDrawer(targetId);
  }

  public splitDrawer(sourceId: number, newName: string, itemIds: number[]): WorkDrawer | null {
    const src = this.getDrawer(sourceId);
    if (!src || itemIds.length === 0) return null;
    const picked = (src.items ?? []).filter((it) => itemIds.includes(it.id));
    if (picked.length === 0) return null;

    const created = this.createDrawer({
      name: newName.trim() || `${src.name}（拆分）`,
      category: src.category,
      description: `从「${src.name}」拆分出的子工作抽屉。`,
      tags: [...src.tags],
      color: src.color,
      dateLabel: src.dateLabel,
      items: picked.map((it) => ({
        filePath: it.filePath,
        displayName: it.displayName,
        itemType: it.itemType,
        role: it.role,
        note: it.note,
      })),
    });

    for (const it of picked) {
      this.removeItemFromDrawer(sourceId, it.id);
    }

    this.addTimelineEvent(sourceId, {
      eventDate: formatIsoDate(Date.now()),
      title: `拆分出新抽屉「${created.name}」`,
      detail: `移出 ${picked.length} 个关联项（原文件位置未变动）`,
      eventType: 'milestone',
    });

    return created;
  }

  public addTimelineEvent(
    drawerId: number,
    ev: { eventDate: string; title: string; detail?: string; eventType?: DrawerTimelineEvent['eventType'] }
  ): DrawerTimelineEvent {
    const info = this.db
      .prepare(
        `INSERT INTO drawer_timeline (drawer_id, event_date, title, detail, event_type)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(drawerId, ev.eventDate, ev.title, ev.detail ?? '', ev.eventType ?? 'milestone');

    return {
      id: Number(info.lastInsertRowid),
      drawerId,
      eventDate: ev.eventDate,
      title: ev.title,
      detail: ev.detail ?? '',
      sourcePath: null,
      eventType: ev.eventType ?? 'milestone',
    };
  }

  // ==================== Knowledge Graph ====================

  public getKnowledgeGraph(): KnowledgeGraphData {
    const drawers = this.listDrawers();
    const nodes: KnowledgeGraphData['nodes'] = [];
    const edges: KnowledgeGraphData['edges'] = [];
    const seen = new Set<string>();

    const addNode = (n: KnowledgeGraphData['nodes'][number]) => {
      if (seen.has(n.id)) return;
      seen.add(n.id);
      nodes.push(n);
    };

    for (const d of drawers) {
      const dNodeId = `drawer:${d.id}`;
      addNode({
        id: dNodeId,
        label: d.name,
        kind: 'drawer',
        category: d.category,
        color: d.color,
        drawerId: d.id,
        meta: `${d.itemCount} 个关联项 · ${d.dateLabel}`,
      });

      for (const item of d.items ?? []) {
        const driveId = `drive:${item.drive}`;
        addNode({
          id: driveId,
          label: `${item.drive} 盘`,
          kind: 'drive',
          meta: '本地磁盘',
        });

        const dirPath = item.itemType === 'folder' ? item.filePath : path.dirname(item.filePath);
        const dirId = `dir:${dirPath.toLowerCase()}`;
        addNode({
          id: dirId,
          label: path.basename(dirPath) || dirPath,
          kind: 'directory',
          path: dirPath,
          meta: dirPath,
        });

        edges.push({ source: driveId, target: dirId });

        const fileId = `file:${item.filePath.toLowerCase()}`;
        addNode({
          id: fileId,
          label: item.displayName,
          kind: 'file',
          path: item.filePath,
          meta: item.filePath,
        });

        edges.push({ source: dNodeId, target: fileId, label: item.role || '关联' });
        if (dirId !== fileId) {
          edges.push({ source: dirId, target: fileId });
        }
      }
    }

    // Deduplicate edges
    const edgeSeen = new Set<string>();
    const uniqueEdges = edges.filter((e) => {
      const k = `${e.source}->${e.target}`;
      if (edgeSeen.has(k)) return false;
      edgeSeen.add(k);
      return true;
    });

    return { nodes, edges: uniqueEdges };
  }

  // ==================== AI Models ====================

  public listModels(): AIModelConfig[] {
    const rows = this.db.prepare('SELECT * FROM ai_models ORDER BY is_active DESC, id ASC').all() as Array<{
      id: number;
      name: string;
      provider: string;
      base_url: string;
      api_key: string;
      model_id: string;
      embedding_model: string;
      is_active: number;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      provider: r.provider as AIModelConfig['provider'],
      baseUrl: r.base_url,
      apiKey: r.api_key,
      modelId: r.model_id,
      embeddingModel: r.embedding_model,
      isActive: Boolean(r.is_active),
      createdAt: r.created_at,
    }));
  }

  public getActiveModel(): AIModelConfig | null {
    const models = this.listModels();
    return models.find((m) => m.isActive) ?? models[0] ?? null;
  }

  public saveModel(model: Omit<AIModelConfig, 'id' | 'createdAt'> & { id?: number }): AIModelConfig {
    const now = new Date().toISOString();
    const existingCount = (this.db.prepare('SELECT COUNT(*) as c FROM ai_models').get() as { c: number }).c;
    const shouldActivate = model.isActive || existingCount === 0;

    if (shouldActivate) {
      this.db.prepare('UPDATE ai_models SET is_active = 0').run();
    }

    if (model.id) {
      this.db
        .prepare(
          `UPDATE ai_models SET name = ?, provider = ?, base_url = ?, api_key = ?, model_id = ?, embedding_model = ?, is_active = ?
           WHERE id = ?`
        )
        .run(
          model.name.trim(),
          model.provider,
          model.baseUrl.trim(),
          model.apiKey.trim(),
          model.modelId.trim(),
          (model.embeddingModel ?? '').trim(),
          shouldActivate ? 1 : 0,
          model.id
        );
      return this.listModels().find((m) => m.id === model.id)!;
    }

    const info = this.db
      .prepare(
        `INSERT INTO ai_models (name, provider, base_url, api_key, model_id, embedding_model, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        model.name.trim(),
        model.provider,
        model.baseUrl.trim(),
        model.apiKey.trim(),
        model.modelId.trim(),
        (model.embeddingModel ?? '').trim(),
        shouldActivate ? 1 : 0,
        now
      );

    return this.listModels().find((m) => m.id === Number(info.lastInsertRowid))!;
  }

  public deleteModel(id: number): void {
    this.db.prepare('DELETE FROM ai_models WHERE id = ?').run(id);
    const active = this.db.prepare('SELECT id FROM ai_models WHERE is_active = 1').get();
    if (!active) {
      const first = this.db.prepare('SELECT id FROM ai_models ORDER BY id ASC LIMIT 1').get() as
        | { id: number }
        | undefined;
      if (first) {
        this.db.prepare('UPDATE ai_models SET is_active = 1 WHERE id = ?').run(first.id);
      }
    }
  }

  public setActiveModel(id: number): void {
    this.db.prepare('UPDATE ai_models SET is_active = 0').run();
    this.db.prepare('UPDATE ai_models SET is_active = 1 WHERE id = ?').run(id);
  }

  // ==================== Chat Sessions & Messages ====================

  public listChatSessions(): ChatSession[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_sessions ORDER BY updated_at DESC')
      .all() as Array<{ id: string; title: string; created_at: string; updated_at: string }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public createChatSession(title = '新工作对话'): ChatSession {
    const id = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO chat_sessions (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, title, now, now);
    return { id, title, createdAt: now, updatedAt: now };
  }

  public deleteChatSession(sessionId: string): void {
    this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId);
  }

  public updateChatSessionTitle(sessionId: string, title: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?')
      .run(title.slice(0, 40), new Date().toISOString(), sessionId);
  }

  public getChatMessages(sessionId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? ORDER BY id ASC')
      .all(sessionId) as Array<{
      id: number;
      session_id: string;
      role: string;
      content: string;
      thinking_text?: string | null;
      parts_json?: string | null;
      usage_json?: string | null;
      is_compacted?: number | null;
      attachments_json?: string | null;
      tool_traces_json: string | null;
      referenced_paths_json: string | null;
      proposals_json: string | null;
      created_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      sessionId: r.session_id,
      role: r.role as 'user' | 'assistant',
      content: r.content,
      thinkingText: r.thinking_text || undefined,
      parts: r.parts_json ? JSON.parse(r.parts_json) : undefined,
      usage: r.usage_json ? JSON.parse(r.usage_json) : undefined,
      isCompacted: Boolean(r.is_compacted),
      attachments: r.attachments_json ? JSON.parse(r.attachments_json) : undefined,
      toolTraces: r.tool_traces_json ? JSON.parse(r.tool_traces_json) : undefined,
      referencedPaths: r.referenced_paths_json ? JSON.parse(r.referenced_paths_json) : undefined,
      proposals: r.proposals_json ? JSON.parse(r.proposals_json) : undefined,
      createdAt: r.created_at,
    }));
  }

  public saveChatMessage(msg: Omit<ChatMessage, 'id' | 'createdAt'>): ChatMessage {
    const now = new Date().toISOString();
    const compactAttachments = msg.attachments?.map((a) => ({
      ...a,
      extractedText: a.extractedText ? a.extractedText.slice(0, 6000) : undefined,
    }));
    const compactParts = msg.parts?.map((p) =>
      p.type === 'tool' && p.output && p.output.length > 12000
        ? { ...p, output: `${p.output.slice(0, 12000)}\n...[已截断，原始长度 ${p.output.length} 字符]` }
        : p
    );

    const info = this.db
      .prepare(
        `INSERT INTO chat_messages (session_id, role, content, thinking_text, parts_json, usage_json, is_compacted, attachments_json, tool_traces_json, referenced_paths_json, proposals_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        msg.sessionId,
        msg.role,
        msg.content,
        msg.thinkingText ?? null,
        compactParts ? JSON.stringify(compactParts) : null,
        msg.usage ? JSON.stringify(msg.usage) : null,
        msg.isCompacted ? 1 : 0,
        compactAttachments ? JSON.stringify(compactAttachments) : null,
        msg.toolTraces ? JSON.stringify(msg.toolTraces) : null,
        msg.referencedPaths ? JSON.stringify(msg.referencedPaths) : null,
        msg.proposals ? JSON.stringify(msg.proposals) : null,
        now
      );

    this.db
      .prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?')
      .run(now, msg.sessionId);

    return {
      ...msg,
      id: Number(info.lastInsertRowid),
      createdAt: now,
    };
  }

  public getSessionPiTranscript(sessionId: string): unknown[] {
    const row = this.db
      .prepare('SELECT pi_transcript_json FROM chat_sessions WHERE id = ?')
      .get(sessionId) as { pi_transcript_json: string | null } | undefined;
    if (!row?.pi_transcript_json) return [];
    try {
      const parsed = JSON.parse(row.pi_transcript_json);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public saveSessionPiTranscript(sessionId: string, transcript: unknown[]): void {
    const isContextSummary = (msg: unknown): boolean => {
      if (!msg || typeof msg !== 'object') return false;
      const content = (msg as Record<string, unknown>).content;
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .map((c) =>
                  c && typeof c === 'object' && (c as { type?: string }).type === 'text'
                    ? String((c as { text?: string }).text ?? '')
                    : ''
                )
                .join(' ')
            : '';
      return text.includes('上下文压缩摘要');
    };
    const latestSummary = [...transcript].reverse().find(isContextSummary);
    const estimateTranscriptTokens = (msg: unknown): number => {
      if (!msg || typeof msg !== 'object') return 1;
      const content = (msg as Record<string, unknown>).content;
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .map((c) =>
                  c && typeof c === 'object' && (c as { type?: string }).type === 'text'
                    ? String((c as { text?: string }).text ?? '')
                    : ''
                )
                .join('')
            : '';
      let cjk = 0;
      for (const ch of text) {
        const cp = ch.codePointAt(0) ?? 0;
        if (cp >= 0x2e80 && cp <= 0x9fff) cjk++;
      }
      return Math.max(1, Math.ceil(cjk + Math.max(0, text.length - cjk) / 4)) + 8;
    };
    // Keep roughly the same budget as the automatic compaction threshold
    // instead of dropping history by message count (80 messages can be tiny
    // or several hundred thousand tokens).
    const maxTranscriptTokens = 500_000;
    let startIndex = transcript.length;
    let accumulated = 0;
    while (startIndex > 0) {
      const next = estimateTranscriptTokens(transcript[startIndex - 1]);
      if (startIndex < transcript.length && accumulated + next > maxTranscriptTokens) break;
      accumulated += next;
      startIndex--;
    }
    // Never begin a persisted transcript on an orphaned tool result.
    while (
      startIndex > 0 &&
      (transcript[startIndex] as { role?: string } | undefined)?.role === 'toolResult'
    ) {
      startIndex--;
    }
    let selected = transcript.slice(startIndex);
    if (latestSummary && !selected.includes(latestSummary)) selected = [latestSummary, ...selected];
    const summaryAt = selected.indexOf(latestSummary);
    if (summaryAt === 0) {
      while (
        selected.length > 1 &&
        (selected[1] as { role?: string } | undefined)?.role === 'toolResult'
      ) {
        selected.splice(1, 1);
      }
    }
    while (
      selected.length > 0 &&
      (selected[0] as { role?: string } | undefined)?.role === 'toolResult'
    ) {
      selected.shift();
    }
    // Keep toolResult text blocks capped so SQLite stays lightweight while keeping lossless multi-turn tool memory.
    const safeTranscript = selected.map((msg) => {
      if (!msg || typeof msg !== 'object') return msg;
      const m = msg as Record<string, unknown>;
      if (m.role === 'toolResult' && Array.isArray(m.content)) {
        return {
          ...m,
          content: m.content.map((c: unknown) => {
            if (c && typeof c === 'object' && (c as { type?: string }).type === 'text') {
              const t = String((c as { text?: string }).text ?? '');
              if (t.length > 14000) {
                return { type: 'text', text: `${t.slice(0, 14000)}\n...[已截断，原始 ${t.length} 字符]` };
              }
            }
            return c;
          }),
        };
      }
      if (m.role === 'user' && Array.isArray(m.content)) {
        // Avoid duplicating huge raw base64 images forever in transcript; keep text summary
        return {
          ...m,
          content: m.content.map((c: unknown) =>
            c && typeof c === 'object' && (c as { type?: string }).type === 'image'
              ? { type: 'text', text: '[历史轮次附带图片]' }
              : c
          ),
        };
      }
      return msg;
    });
    this.db
      .prepare('UPDATE chat_sessions SET pi_transcript_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(safeTranscript), new Date().toISOString(), sessionId);
  }

  public clearSessionPiTranscript(sessionId: string): void {
    this.db
      .prepare('UPDATE chat_sessions SET pi_transcript_json = NULL WHERE id = ?')
      .run(sessionId);
  }

  public deleteChatMessagesFrom(sessionId: string, fromMessageId: number): void {
    this.db
      .prepare('DELETE FROM chat_messages WHERE session_id = ? AND id >= ?')
      .run(sessionId, fromMessageId);
    // Clear cached Pi transcript so next turn rebuilds cleanly from remaining chat_messages
    this.clearSessionPiTranscript(sessionId);
  }

  public replaceSessionWithCompactedSummary(
    sessionId: string,
    summaryMarkdown: string,
    keepMessages: ChatMessage[] = []
  ): ChatMessage {
    this.db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(sessionId);
    this.clearSessionPiTranscript(sessionId);
    const summary = this.saveChatMessage({
      sessionId,
      role: 'assistant',
      content: summaryMarkdown,
      isCompacted: true,
    });
    // Pi-style compaction keeps a recent tail verbatim instead of replacing the
    // whole session with a summary; re-save it after the checkpoint message.
    for (const m of keepMessages) {
      this.saveChatMessage({
        sessionId,
        role: m.role,
        content: m.content,
        thinkingText: m.thinkingText,
        parts: m.parts,
        usage: m.usage,
        attachments: m.attachments,
        toolTraces: m.toolTraces,
        referencedPaths: m.referencedPaths,
        proposals: m.proposals,
      });
    }
    return summary;
  }

  // ==================== Cross-Session Long-Term Memories ====================

  public listAgentMemories(): AgentMemory[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_memories ORDER BY id DESC LIMIT 100')
      .all() as Array<{
      id: number;
      content: string;
      category: string;
      source: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      content: r.content,
      category: r.category,
      source: (r.source === 'agent' ? 'agent' : 'user') as 'user' | 'agent',
      createdAt: r.created_at,
    }));
  }

  public addAgentMemory(content: string, category = '偏好', source: 'user' | 'agent' = 'user'): AgentMemory {
    const clean = content.trim().slice(0, 600);
    const now = new Date().toISOString();
    const info = this.db
      .prepare('INSERT INTO agent_memories (content, category, source, created_at) VALUES (?, ?, ?, ?)')
      .run(clean, category.trim() || '偏好', source, now);
    return {
      id: Number(info.lastInsertRowid),
      content: clean,
      category: category.trim() || '偏好',
      source,
      createdAt: now,
    };
  }

  public deleteAgentMemory(id: number): void {
    this.db.prepare('DELETE FROM agent_memories WHERE id = ?').run(id);
  }

  public markProposalApplied(messageId: number, proposalId: string, executionOutput?: string): void {
    const row = this.db
      .prepare('SELECT proposals_json FROM chat_messages WHERE id = ?')
      .get(messageId) as { proposals_json: string | null } | undefined;
    if (!row?.proposals_json) return;
    const proposals = JSON.parse(row.proposals_json) as Array<{
      id: string;
      applied?: boolean;
      executionOutput?: string;
    }>;
    for (const p of proposals) {
      if (p.id === proposalId) {
        p.applied = true;
        if (executionOutput !== undefined) p.executionOutput = executionOutput;
      }
    }
    this.db
      .prepare('UPDATE chat_messages SET proposals_json = ? WHERE id = ?')
      .run(JSON.stringify(proposals), messageId);
  }
}
