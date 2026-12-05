import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ExternalAgentSummary,
  ExternalChatScanProgress,
  ExternalChatScanResult,
  ExternalConversation,
  ExternalConversationMessage,
} from '../../shared/types';
import type { DrawerDatabase } from '../db/database';
import { APP_PROJECT_ROOTS, KNOWN_AGENT_ROOTS, WORK_ROOTS } from './junkInventory';

interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  /** Directories that prove the agent exists on this machine. */
  roots: string[];
}

export type ExternalTrashFn = (targetPath: string) => Promise<void>;

const HEAD_BYTES = 512 * 1024;
const TAIL_BYTES = 96 * 1024;
const MAX_PARSE_BYTES = 8 * 1024 * 1024;

function homePath(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}

export function discoverAgentRoots(): AgentDefinition[] {
  return [
    {
      id: 'claude-code',
      name: 'Claude Code',
      description: 'Claude Code / Claude Desktop 的会话记录（~/.claude/projects）',
      roots: [homePath('.claude', 'projects')],
    },
    {
      id: 'codex',
      name: 'Codex',
      description: 'OpenAI Codex 的会话记录与本地线程索引（~/.codex/sessions + state_5.sqlite）',
      roots: [homePath('.codex', 'sessions'), homePath('.codex', 'archived_sessions')],
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      description: 'Google Antigravity 的对话轨迹（~/.gemini/*/brain）',
      roots: [homePath('.gemini', 'antigravity', 'brain'), homePath('.gemini', 'antigravity-zh', 'brain')],
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      description: 'Gemini CLI 的会话记录（~/.gemini/tmp/*/chats）',
      roots: [homePath('.gemini', 'tmp')],
    },
    {
      id: 'cline',
      name: 'Cline',
      description: 'Cline 的任务会话记录（~/.cline/tasks）',
      roots: [homePath('.cline', 'tasks')],
    },
    {
      id: 'qoder',
      name: 'Qoder',
      description: 'Qoder CLI 的会话记录（~/.qoder-cn/projects）',
      roots: [homePath('.qoder-cn', 'projects'), homePath('.qoder', 'projects')],
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      description: 'WorkBuddy 的本地会话索引（~/.workbuddy/workbuddy.db）',
      roots: [homePath('.workbuddy')],
    },
    {
      id: 'zcode',
      name: 'ZCode',
      description: 'ZCode CLI 的会话记录（~/.zcode/cli/db/db.sqlite）',
      roots: [homePath('.zcode', 'cli')],
    },
  ];
}

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function openReadOnlyDatabase(p: string): DatabaseSync | null {
  if (!fs.existsSync(p)) return null;
  try {
    return new DatabaseSync(p, { readOnly: true });
  } catch {
    return null;
  }
}

function readChunk(filePath: string, start: number, length: number): string {
  if (length <= 0) return '';
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(length);
    const read = fs.readSync(fd, buf, 0, length, Math.max(0, start));
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function readHeadAndTail(filePath: string, size: number): string {
  if (size <= HEAD_BYTES + TAIL_BYTES) {
    return readChunk(filePath, 0, Math.min(size, MAX_PARSE_BYTES));
  }
  const head = readChunk(filePath, 0, HEAD_BYTES);
  const tail = readChunk(filePath, Math.max(0, size - TAIL_BYTES), TAIL_BYTES);
  return `${head}\n${tail}`;
}

function parseJsonLines(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (parsed && typeof parsed === 'object') out.push(parsed as Record<string, unknown>);
    } catch {
      // Truncated first/last line is expected when reading chunks.
    }
  }
  return out;
}

function textFromUnknown(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const block of value) {
      if (!block || typeof block !== 'object') continue;
      const b = block as Record<string, unknown>;
      if (typeof b.text === 'string') parts.push(b.text);
      else if (typeof b.thinking === 'string') parts.push(b.thinking);
      else if (typeof b.content === 'string') parts.push(b.content);
    }
    return parts.join('\n');
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.content === 'string') return obj.content;
  }
  return '';
}

function looksLikeSystemContext(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^<\/?[a-z_][\w-]*>/i.test(t)) return true;
  if (/^[A-Za-z]:\\/.test(t)) return true;
  if (/^\/(?:Users|home|var|tmp)\//.test(t)) return true;
  if (/^#\s*(AGENTS\.md|instructions)/i.test(t)) return true;
  if (/^You are (Codex|Claude|an? AI)/i.test(t)) return true;
  if (/^Caveat:\s*The messages below/i.test(t)) return true;
  if (/<environment_context>|<user_instructions>|system-reminder>/i.test(t)) return true;
  return false;
}

export function cleanConversationTitle(raw: string): string {
  let text = String(raw ?? '')
    .replace(/<USER_REQUEST>/gi, '')
    .replace(/<\/USER_REQUEST>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<[^>\n]{1,80}>/g, '')
    .replace(/\[\d{4}-\d{2}-\d{2}[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  // Prefer the first meaningful sentence / line.
  const sentence = text.split(/[。！？!?\n]/).map((s) => s.trim()).find((s) => s.length >= 2) ?? text;
  text = sentence.replace(/\s+/g, ' ').trim();
  return text.length > 64 ? `${text.slice(0, 64)}…` : text;
}

function timestampOf(value: unknown): string {
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof value === 'number' && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return '';
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let from = 0;
  while (true) {
    const idx = text.indexOf(needle, from);
    if (idx < 0) break;
    count++;
    from = idx + needle.length;
  }
  return count;
}

function absoluteProjectPaths(text: string): string[] {
  const out: string[] = [];
  const matches = text.match(/[A-Za-z]:\\[^\s"'<>|]+/g) ?? [];
  for (const m of matches) {
    const cleaned = m.replace(/[\\/]+$/, '');
    if (!/\\scratch\\/i.test(cleaned)) continue;
    const parts = cleaned.split(/[\\/]/);
    const idx = parts.findIndex((p) => p.toLowerCase() === 'scratch');
    if (idx >= 0 && parts[idx + 1]) out.push(parts.slice(0, idx + 2).join('\\'));
  }
  return out;
}

function normalizeLongPath(value: string): string {
  return value.startsWith('\\\\?\\') ? value.slice(4) : value;
}

function projectFromCwd(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = normalizeLongPath(value.trim()).replace(/[\\/]+$/, '');
  if (!/^[A-Za-z]:\\/.test(trimmed)) return '';
  if (trimmed.length <= 3) return '';
  return trimmed;
}

interface ParsedMeta {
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
}

function baseMeta(
  def: AgentDefinition,
  sourcePath: string,
  format: string,
  st: fs.Stats
): ParsedMeta {
  return {
    agentId: def.id,
    agentName: def.name,
    sessionId: path.basename(sourcePath).replace(/\.(jsonl|json)$/i, ''),
    title: '',
    projectPath: '',
    sourcePath,
    sourceFormat: format,
    messageCount: 0,
    sizeBytes: st.size,
    fileMtime: Math.floor(st.mtimeMs),
    createdAt: new Date(st.birthtimeMs || st.ctimeMs || st.mtimeMs).toISOString(),
    updatedAt: new Date(st.mtimeMs).toISOString(),
  };
}

function parseClaudeMeta(def: AgentDefinition, filePath: string, st: fs.Stats): ParsedMeta | null {
  const meta = baseMeta(def, filePath, 'claude-jsonl', st);
  const text = readHeadAndTail(filePath, st.size);
  const lines = parseJsonLines(text);
  let title = '';
  let cwd = '';
  let firstTs = '';
  let lastTs = '';
  let messageCount = 0;

  for (const obj of lines) {
    if (typeof obj.sessionId === 'string' && obj.sessionId) meta.sessionId = obj.sessionId;
    if (!cwd && typeof obj.cwd === 'string') cwd = projectFromCwd(obj.cwd);
    if (obj.type === 'custom-title' && typeof obj.customTitle === 'string') {
      title = cleanConversationTitle(obj.customTitle) || title;
    }
    if (obj.type === 'summary' && typeof obj.summary === 'string' && !title) {
      title = cleanConversationTitle(obj.summary);
    }
    const ts = timestampOf(obj.timestamp);
    if (ts) {
      if (!firstTs) firstTs = ts;
      lastTs = ts;
    }
    if (obj.type === 'user' || obj.type === 'assistant') {
      const msg = obj.message as Record<string, unknown> | undefined;
      if (!msg) continue;
      const role = String(msg.role ?? obj.type);
      if (role !== 'user' && role !== 'assistant') continue;
      const contentText = textFromUnknown(msg.content);
      if (!contentText.trim()) continue;
      messageCount++;
      if (role === 'user' && !title && obj.isSidechain !== true && !looksLikeSystemContext(contentText)) {
        title = cleanConversationTitle(contentText);
      }
    }
  }

  if (!title) title = path.basename(filePath).replace(/\.jsonl$/i, '').slice(0, 64);
  meta.title = title;
  meta.projectPath = cwd;
  meta.messageCount = messageCount || Math.max(1, Math.round(st.size / 800));
  meta.createdAt = firstTs || meta.createdAt;
  meta.updatedAt = lastTs || meta.updatedAt;
  return meta;
}

function parseCodexMeta(def: AgentDefinition, filePath: string, st: fs.Stats): ParsedMeta | null {
  const meta = baseMeta(def, filePath, 'codex-jsonl', st);
  const text = readHeadAndTail(filePath, st.size);
  const lines = parseJsonLines(text);
  let title = '';
  let firstTs = '';
  let lastTs = '';
  let messageCount = 0;

  for (const obj of lines) {
    const ts = timestampOf(obj.timestamp);
    if (ts) {
      if (!firstTs) firstTs = ts;
      lastTs = ts;
    }
    const payload = obj.payload as Record<string, unknown> | undefined;
    if (obj.type === 'session_meta' && payload) {
      if (typeof payload.session_id === 'string') meta.sessionId = payload.session_id;
      if (!meta.projectPath) meta.projectPath = projectFromCwd(payload.cwd);
      const metaTs = timestampOf(payload.timestamp);
      if (metaTs) meta.createdAt = metaTs;
    }
    if (obj.type !== 'response_item' || !payload || payload.type !== 'message') continue;
    const role = String(payload.role ?? '');
    if (role !== 'user' && role !== 'assistant') continue;
    const contentText = textFromUnknown(payload.content);
    if (!contentText.trim()) continue;
    messageCount++;
    if (role === 'user' && !title && !looksLikeSystemContext(contentText)) {
      title = cleanConversationTitle(contentText);
    }
  }

  if (!title) {
    const m = path.basename(filePath).match(/rollout-(\d{4}-\d{2}-\d{2})/i);
    title = m ? `Codex ${m[1]} 会话` : path.basename(filePath).replace(/\.jsonl$/i, '').slice(0, 64);
  }
  meta.title = title;
  meta.messageCount = messageCount || Math.max(1, Math.round(st.size / 900));
  meta.createdAt = firstTs || meta.createdAt;
  meta.updatedAt = lastTs || meta.updatedAt;
  return meta;
}

function parseAntigravityMeta(def: AgentDefinition, filePath: string, st: fs.Stats): ParsedMeta | null {
  const meta = baseMeta(def, filePath, 'antigravity-jsonl', st);
  const brainDir = path.basename(path.dirname(path.dirname(path.dirname(filePath))));
  if (brainDir) meta.sessionId = brainDir;
  const text = readHeadAndTail(filePath, st.size);
  const lines = parseJsonLines(text);
  let title = '';
  let firstTs = '';
  let lastTs = '';
  let messageCount = 0;
  const pathCounts = new Map<string, number>();

  for (const obj of lines) {
    const ts = timestampOf(obj.created_at);
    if (ts) {
      if (!firstTs) firstTs = ts;
      lastTs = ts;
    }
    const type = String(obj.type ?? '');
    const source = String(obj.source ?? '');
    const content = textFromUnknown(obj.content);
    if (type === 'USER_INPUT' && source === 'USER_EXPLICIT') {
      messageCount++;
      if (!title && content.trim()) title = cleanConversationTitle(content);
    } else if (type === 'PLANNER_RESPONSE') {
      messageCount++;
      for (const p of absoluteProjectPaths(content)) {
        pathCounts.set(p, (pathCounts.get(p) ?? 0) + 1);
      }
    }
  }

  // A path mentioned once may just be a tool result or an example. Require it
  // to recur before offering to delete that folder with the conversation.
  let bestPath = '';
  let bestCount = 0;
  for (const [p, count] of pathCounts) {
    if (count > bestCount) {
      bestPath = p;
      bestCount = count;
    }
  }
  if (bestCount >= 2) meta.projectPath = bestPath;

  if (!title) title = `Antigravity 对话 ${meta.sessionId.slice(0, 8)}`;
  meta.title = title;
  meta.messageCount = messageCount || Math.max(1, Math.round(st.size / 1200));
  meta.createdAt = firstTs || meta.createdAt;
  meta.updatedAt = lastTs || meta.updatedAt;
  return meta;
}

function parseGeminiCliMeta(def: AgentDefinition, filePath: string, st: fs.Stats): ParsedMeta | null {
  if (st.size > MAX_PARSE_BYTES) return null;
  const meta = baseMeta(def, filePath, 'gemini-json', st);
  let data: Record<string, unknown>;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const messages = (data.messages ?? data.history) as unknown;
  let title = '';
  let count = 0;
  let lastTs = '';
  if (Array.isArray(messages)) {
    for (const item of messages) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const role = String(m.type ?? m.role ?? '');
      const content = textFromUnknown(m.content);
      if (!content.trim()) continue;
      count++;
      if ((role === 'user' || role === 'human') && !title) title = cleanConversationTitle(content);
      const ts = timestampOf(m.timestamp ?? m.createdAt);
      if (ts) lastTs = ts;
    }
  }
  if (typeof data.sessionId === 'string') meta.sessionId = data.sessionId;
  if (!title) title = path.basename(filePath).replace(/\.json$/i, '').slice(0, 64);
  meta.title = title;
  meta.messageCount = count;
  meta.updatedAt = lastTs || meta.updatedAt;
  return meta;
}

function parseClineMeta(def: AgentDefinition, filePath: string, st: fs.Stats): ParsedMeta | null {
  if (st.size > MAX_PARSE_BYTES) return null;
  const meta = baseMeta(def, filePath, 'cline-json', st);
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
  const messages = Array.isArray(data)
    ? data
    : (data as Record<string, unknown>)?.messages;
  let title = '';
  let count = 0;
  if (Array.isArray(messages)) {
    for (const item of messages) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const content = textFromUnknown(m.content ?? m.text);
      if (!content.trim()) continue;
      count++;
      if ((m.role === 'user' || m.type === 'user') && !title) title = cleanConversationTitle(content);
    }
  }
  if (!title) title = path.basename(path.dirname(filePath));
  meta.title = title;
  meta.messageCount = count;
  return meta;
}

function collectFiles(
  root: string,
  maxDepth: number,
  matcher: (filePath: string, name: string) => boolean
): string[] {
  const out: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth && !entry.name.startsWith('.')) {
          stack.push({ dir: full, depth: current.depth + 1 });
        }
        continue;
      }
      if (entry.isFile() && matcher(full, entry.name)) out.push(full);
    }
  }
  return out;
}

export class ExternalChatService {
  private scanning = false;
  private codexIndexReadFailed = false;

  constructor(
    private db: DrawerDatabase,
    private emit: (ev: ExternalChatScanProgress) => void = () => {}
  ) {}

  private databaseConversationMetas(def: AgentDefinition): ParsedMeta[] {
    if (def.id === 'workbuddy') return this.workBuddyMetas(def);
    if (def.id === 'zcode') return this.zcodeMetas(def);
    if (def.id === 'codex') return this.codexMetas(def);
    return [];
  }

  /**
   * Codex keeps a local thread index in state_5.sqlite even after its
   * rollout-*.jsonl transcript is gone (cloud/remote threads, cleaned cache).
   * List those index-only threads by name, while keeping a real rollout path
   * whenever one exists so message loading still works.
   */
  private codexMetas(def: AgentDefinition): ParsedMeta[] {
    const dbPath = homePath('.codex', 'state_5.sqlite');
    const db = openReadOnlyDatabase(dbPath);
    if (!db && fs.existsSync(dbPath)) this.codexIndexReadFailed = true;
    const hidden = this.db.getExternalHiddenSources();
    const out: ParsedMeta[] = [];
    const usedFiles = new Set<string>();

    if (db) {
      try {
        const rows = db
          .prepare(
            `SELECT id, rollout_path, title, name, first_user_message, cwd,
                    created_at_ms, updated_at_ms, thread_source
             FROM threads ORDER BY updated_at_ms DESC`
          )
          .all() as Array<Record<string, unknown>>;
        for (const row of rows) {
          const id = String(row.id ?? '');
          if (!id) continue;
          const file = row.rollout_path ? normalizeLongPath(String(row.rollout_path)) : '';
          const st = file ? safeStat(file) : null;
          let meta: ParsedMeta | null = null;
          if (file && st?.isFile()) {
            usedFiles.add(path.resolve(file).toLowerCase());
          }
          // Guardian reviews and sub-agent threads are implementation details,
          // not conversations the user started. Keep their rollout paths in
          // usedFiles so the orphan-file fallback does not add them back.
          if (row.thread_source === 'guardian_review' || row.thread_source === 'subagent') continue;
          if (file && st?.isFile()) {
            meta = parseCodexMeta(def, file, st);
            if (meta) meta.sessionId = id;
          }
          if (!meta) {
            const updated = Number(row.updated_at_ms ?? row.created_at_ms ?? 0);
            const created = Number(row.created_at_ms ?? updated);
            meta = {
              agentId: def.id,
              agentName: def.name,
              sessionId: id,
              title:
                cleanConversationTitle(String(row.name ?? '')) ||
                cleanConversationTitle(String(row.title ?? '')) ||
                cleanConversationTitle(String(row.first_user_message ?? '')) ||
                `Codex 会话 ${id.slice(0, 8)}`,
              projectPath: projectFromCwd(row.cwd),
              sourcePath: `codex-thread://${id}`,
              sourceFormat: 'codex-thread-sqlite',
              messageCount: 0,
              sizeBytes: 0,
              fileMtime: updated,
              createdAt: timestampOf(created) || new Date(created).toISOString(),
              updatedAt: timestampOf(updated) || new Date(updated).toISOString(),
            };
          }
          if (hidden.has(meta.sourcePath)) continue;
          // state_5 has a human-readable title and the authoritative cwd; the
          // rollout JSONL can be stale or contain an environment-context title.
          meta.title =
            cleanConversationTitle(String(row.name ?? '')) ||
            cleanConversationTitle(String(row.title ?? '')) ||
            meta.title;
          const cwd = projectFromCwd(row.cwd);
          if (cwd) meta.projectPath = cwd;
          const updated = Number(row.updated_at_ms ?? 0);
          if (updated > 0) meta.updatedAt = timestampOf(updated) || meta.updatedAt;
          out.push(meta);
        }
      } catch {
        this.codexIndexReadFailed = true;
        // Fall through to the rollout files below.
      } finally {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
    }

    // Keep rollout files that are not referenced by state_5 (older archives).
    for (const root of def.roots) {
      if (!fs.existsSync(root)) continue;
      for (const file of collectFiles(root, 6, (_p, name) => /\.jsonl$/i.test(name))) {
        if (usedFiles.has(path.resolve(file).toLowerCase())) continue;
        const st = safeStat(file);
        if (!st?.isFile()) continue;
        const meta = parseCodexMeta(def, file, st);
        if (!meta || hidden.has(meta.sourcePath)) continue;
        out.push(meta);
      }
    }
    return out;
  }

  private workBuddyMetas(def: AgentDefinition): ParsedMeta[] {
    const db = openReadOnlyDatabase(homePath('.workbuddy', 'workbuddy.db'));
    if (!db) return [];
    try {
      const rows = db
        .prepare(
          `SELECT id, cwd, title, custom_title, created_at, updated_at, last_activity_at
           FROM sessions WHERE deleted_at IS NULL ORDER BY updated_at DESC`
        )
        .all() as Array<Record<string, unknown>>;
      return rows.map((row) => {
        const id = String(row.id ?? '');
        const updated = Math.max(
          Number(row.last_activity_at ?? 0),
          Number(row.updated_at ?? 0),
          Number(row.created_at ?? 0)
        );
        const created = Number(row.created_at ?? updated);
        return {
          agentId: def.id,
          agentName: def.name,
          sessionId: id,
          title:
            cleanConversationTitle(String(row.custom_title ?? '')) ||
            cleanConversationTitle(String(row.title ?? '')) ||
            `WorkBuddy 会话 ${id.slice(0, 8)}`,
          projectPath: projectFromCwd(row.cwd),
          sourcePath: `workbuddy://${id}`,
          sourceFormat: 'workbuddy-sqlite',
          messageCount: 0,
          sizeBytes: 0,
          fileMtime: updated,
          createdAt: timestampOf(created) || new Date(created).toISOString(),
          updatedAt: timestampOf(updated) || new Date(updated).toISOString(),
        };
      });
    } catch {
      return [];
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  private zcodeMetas(def: AgentDefinition): ParsedMeta[] {
    const db = openReadOnlyDatabase(homePath('.zcode', 'cli', 'db', 'db.sqlite'));
    if (!db) return [];
    try {
      const rows = db
        .prepare(
          `SELECT id, title, directory, time_created, time_updated
           FROM session WHERE time_deleted IS NULL ORDER BY time_updated DESC`
        )
        .all() as Array<Record<string, unknown>>;
      const count = db.prepare('SELECT COUNT(*) c FROM message WHERE session_id = ?');
      return rows.map((row) => {
        const id = String(row.id ?? '');
        const updated = Number(row.time_updated ?? row.time_created ?? 0);
        const created = Number(row.time_created ?? updated);
        let messageCount = 0;
        try {
          messageCount = Number((count.get(id) as { c?: number } | undefined)?.c ?? 0);
        } catch {
          messageCount = 0;
        }
        return {
          agentId: def.id,
          agentName: def.name,
          sessionId: id,
          title: cleanConversationTitle(String(row.title ?? '')) || `ZCode 会话 ${id.slice(0, 8)}`,
          projectPath: projectFromCwd(row.directory),
          sourcePath: `zcode://${id}`,
          sourceFormat: 'zcode-sqlite',
          messageCount,
          sizeBytes: 0,
          fileMtime: updated,
          createdAt: timestampOf(created) || new Date(created).toISOString(),
          updatedAt: timestampOf(updated) || new Date(updated).toISOString(),
        };
      });
    } catch {
      return [];
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  public listAgents(): ExternalAgentSummary[] {
    const counts = this.db.getExternalAgentCounts();
    const lastScanAt = this.db.getExternalChatLastScan();
    return discoverAgentRoots().map((def) => {
      const available = def.roots.some((root) => fs.existsSync(root));
      const stat = counts.get(def.id);
      return {
        id: def.id,
        name: def.name,
        description: def.description,
        conversationCount: stat?.count ?? 0,
        readableCount: stat?.readableCount ?? 0,
        indexOnlyCount: stat?.indexOnlyCount ?? 0,
        lastUpdatedAt: stat?.lastUpdatedAt ?? null,
        lastScanAt,
        available,
      };
    });
  }

  public async scan(): Promise<ExternalChatScanResult> {
    if (this.scanning) {
      return {
        agents: this.listAgents(),
        total: this.db.listExternalConversations({ limit: 5000 }).length,
        added: 0,
        updated: 0,
        removed: 0,
        scannedAt: new Date().toISOString(),
        lastScanAt: this.db.getExternalChatLastScan(),
      };
    }
    this.scanning = true;
    this.codexIndexReadFailed = false;
    const scannedAt = new Date().toISOString();
    let added = 0;
    let updated = 0;
    let scanned = 0;
    const seen = new Set<string>();
    const scannedAgentIds = new Set<string>();

    try {
      const existing = new Map(
        this.db.listExternalConversations({ limit: 5000 }).map((c) => [c.sourcePath, c])
      );
      const availableAgentIds = new Set(
        discoverAgentRoots()
          .filter((def) => def.roots.some((root) => fs.existsSync(root)))
          .map((def) => def.id)
      );

      for (const def of discoverAgentRoots()) {
        if (!def.roots.some((root) => fs.existsSync(root))) continue;
        scannedAgentIds.add(def.id);
        this.emit({
          status: 'scanning',
          agentId: def.id,
          agentName: def.name,
          scanned,
          total: existing.size,
          message: `正在读取 ${def.name} 的会话记录…`,
        });

        if (def.id === 'workbuddy' || def.id === 'zcode' || def.id === 'codex') {
          const metas = this.databaseConversationMetas(def);
          let pendingTx = 0;
          this.db.beginTransaction();
          try {
            for (const meta of metas) {
              seen.add(meta.sourcePath);
              scanned++;
              const prior = existing.get(meta.sourcePath);
              if (prior && prior.fileMtime === meta.fileMtime && prior.sizeBytes === meta.sizeBytes) {
                continue;
              }
              const res = this.db.upsertExternalConversation(meta);
              if (res.inserted) added++;
              else updated++;
              pendingTx++;
              if (pendingTx >= 40) {
                this.db.commitTransaction();
                await new Promise((resolve) => setImmediate(resolve));
                this.db.beginTransaction();
                pendingTx = 0;
              }
            }
            this.db.commitTransaction();
          } catch (err) {
            this.db.rollbackTransaction();
            throw err;
          }
          await new Promise((resolve) => setImmediate(resolve));
          this.emit({
            status: 'scanning',
            agentId: def.id,
            agentName: def.name,
            scanned,
            total: existing.size,
            message:
              def.id === 'codex' && this.codexIndexReadFailed
                ? 'Codex 索引数据库暂时不可读，本次只显示仍可读取的本地会话'
                : `已读取 ${metas.length} 个 ${def.name} 会话`,
          });
          continue;
        }

        const candidates: Array<{ filePath: string; format: string }> = [];
        for (const root of def.roots) {
          if (!fs.existsSync(root)) continue;
          if (def.id === 'claude-code' || def.id === 'qoder') {
            for (const projectDir of this.safeSubdirs(root)) {
              for (const file of this.safeFiles(projectDir)) {
                if (file.toLowerCase().endsWith('.jsonl')) {
                  candidates.push({ filePath: file, format: 'claude-jsonl' });
                }
              }
            }
          } else if (def.id === 'antigravity') {
            for (const brainDir of this.safeSubdirs(root)) {
              const transcript = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
              const full = path.join(brainDir, '.system_generated', 'logs', 'transcript_full.jsonl');
              if (fs.existsSync(transcript)) candidates.push({ filePath: transcript, format: 'antigravity-jsonl' });
              else if (fs.existsSync(full)) candidates.push({ filePath: full, format: 'antigravity-jsonl' });
            }
          } else if (def.id === 'gemini-cli') {
            for (const projectDir of this.safeSubdirs(root)) {
              const chatsDir = path.join(projectDir, 'chats');
              for (const file of this.safeFiles(chatsDir)) {
                if (/\.json$/i.test(file)) candidates.push({ filePath: file, format: 'gemini-json' });
              }
            }
          } else if (def.id === 'cline') {
            for (const taskDir of this.safeSubdirs(root)) {
              const file = path.join(taskDir, 'api_conversation_history.json');
              if (fs.existsSync(file)) candidates.push({ filePath: file, format: 'cline-json' });
            }
          }
        }

        let pendingTx = 0;
        let inTx = false;
        const flushBatch = () => {
          if (inTx) {
            this.db.commitTransaction();
            inTx = false;
            pendingTx = 0;
          }
        };
        try {
          for (const candidate of candidates) {
            const st = safeStat(candidate.filePath);
            if (!st || !st.isFile()) continue;
            seen.add(candidate.filePath);
            const prior = existing.get(candidate.filePath);
            scanned++;
            if (prior && prior.fileMtime === Math.floor(st.mtimeMs) && prior.sizeBytes === st.size) {
              if (scanned % 30 === 0) {
                flushBatch();
                await new Promise((resolve) => setImmediate(resolve));
              }
              continue;
            }
            let meta: ParsedMeta | null = null;
            try {
              if (candidate.format === 'claude-jsonl') meta = parseClaudeMeta(def, candidate.filePath, st);
              else if (candidate.format === 'codex-jsonl') meta = parseCodexMeta(def, candidate.filePath, st);
              else if (candidate.format === 'antigravity-jsonl') meta = parseAntigravityMeta(def, candidate.filePath, st);
              else if (candidate.format === 'gemini-json') meta = parseGeminiCliMeta(def, candidate.filePath, st);
              else if (candidate.format === 'cline-json') meta = parseClineMeta(def, candidate.filePath, st);
            } catch {
              meta = null;
            }
            if (!meta) continue;
            if (!inTx) {
              this.db.beginTransaction();
              inTx = true;
            }
            const res = this.db.upsertExternalConversation(meta);
            if (res.inserted) added++;
            else updated++;
            pendingTx++;
            if (pendingTx >= 16 || scanned % 8 === 0) {
              flushBatch();
              this.emit({
                status: 'scanning',
                agentId: def.id,
                agentName: def.name,
                scanned,
                total: existing.size,
                message: `已读取 ${scanned} 个会话（新增 ${added}，更新 ${updated}）`,
              });
              await new Promise((resolve) => setImmediate(resolve));
            }
          }
          flushBatch();
        } catch (err) {
          if (inTx) this.db.rollbackTransaction();
          throw err;
        }
      }

      // Only prune records of agents we could actually enumerate this time.
      // A temporarily unreadable Codex index must not wipe its index-only rows.
      const pruneAgentIds = new Set(scannedAgentIds);
      if (this.codexIndexReadFailed) pruneAgentIds.delete('codex');
      let removed = this.db.removeExternalConversationsNotIn(seen, pruneAgentIds);
      removed += this.db.removeExternalConversationsForUnavailableAgents(availableAgentIds);
      // Persist the scan itself, not MAX(conversation.scanned_at): a no-change
      // scan must still advance the "last scan" time shown in the UI.
      this.db.setExternalChatLastScan(new Date().toISOString());
      const result: ExternalChatScanResult = {
        agents: this.listAgents(),
        total: this.db.listExternalConversations({ limit: 5000 }).length,
        added,
        updated,
        removed,
        scannedAt,
        lastScanAt: this.db.getExternalChatLastScan(),
      };
      this.emit({
        status: 'done',
        scanned,
        total: result.total,
        message: `扫描完成：${result.total} 个对话，新增 ${added} 个，更新 ${updated} 个`,
      });
      return result;
    } finally {
      this.scanning = false;
    }
  }

  public readMessages(conversation: ExternalConversation): ExternalConversationMessage[] {
    if (conversation.sourceFormat === 'zcode-sqlite') {
      return this.readZcodeMessages(conversation.sessionId);
    }
    if (conversation.sourceFormat === 'workbuddy-sqlite') {
      // WorkBuddy keeps only a local session index; message bodies live in its cloud.
      return [];
    }
    if (conversation.sourceFormat === 'codex-thread-sqlite') {
      // Codex index-only thread: the rollout file is no longer on this machine.
      return [];
    }
    const st = safeStat(conversation.sourcePath);
    if (!st) return [];
    const raw = st.size <= MAX_PARSE_BYTES
      ? (() => {
          try {
            return fs.readFileSync(conversation.sourcePath, 'utf8');
          } catch {
            return '';
          }
        })()
      : readHeadAndTail(conversation.sourcePath, st.size);
    if (!raw) return [];

    if (conversation.sourceFormat === 'claude-jsonl') {
      return this.parseClaudeMessages(raw);
    }
    if (conversation.sourceFormat === 'codex-jsonl') {
      return this.parseCodexMessages(raw);
    }
    if (conversation.sourceFormat === 'antigravity-jsonl') {
      return this.parseAntigravityMessages(raw);
    }
    if (conversation.sourceFormat === 'gemini-json' || conversation.sourceFormat === 'cline-json') {
      return this.parseGenericJsonMessages(raw);
    }
    return [];
  }

  private readZcodeMessages(sessionId: string): ExternalConversationMessage[] {
    const db = openReadOnlyDatabase(homePath('.zcode', 'cli', 'db', 'db.sqlite'));
    if (!db) return [];
    try {
      const rows = db
        .prepare(
          `SELECT m.data AS message_data, p.data AS part_data
           FROM message m
           LEFT JOIN part p ON p.message_id = m.id
           WHERE m.session_id = ?
           ORDER BY m.sequence, p.sequence`
        )
        .all(sessionId) as Array<{ message_data: string; part_data: string | null }>;
      const out: ExternalConversationMessage[] = [];
      for (const row of rows) {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(row.message_data) as Record<string, unknown>;
        } catch {
          continue;
        }
        const roleRaw = String(message.role ?? '');
        if (roleRaw !== 'user' && roleRaw !== 'assistant') continue;
        if (!row.part_data) continue;
        let part: Record<string, unknown>;
        try {
          part = JSON.parse(row.part_data) as Record<string, unknown>;
        } catch {
          continue;
        }
        if (part.type !== 'text' || typeof part.text !== 'string' || !part.text.trim()) continue;
        const time = message.time as Record<string, unknown> | undefined;
        out.push({
          role: roleRaw,
          text: part.text,
          timestamp: timestampOf(time?.created) || undefined,
        });
      }
      return out;
    } catch {
      return [];
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  private parseClaudeMessages(raw: string): ExternalConversationMessage[] {
    const out: ExternalConversationMessage[] = [];
    for (const obj of parseJsonLines(raw)) {
      if (obj.type !== 'user' && obj.type !== 'assistant') continue;
      const msg = obj.message as Record<string, unknown> | undefined;
      if (!msg) continue;
      const role = String(msg.role ?? obj.type);
      if (role !== 'user' && role !== 'assistant') continue;
      if (obj.isSidechain === true) continue;
      const text = textFromUnknown(msg.content).trim();
      if (!text) continue;
      out.push({ role, text, timestamp: timestampOf(obj.timestamp) || undefined });
    }
    return out;
  }

  private parseCodexMessages(raw: string): ExternalConversationMessage[] {
    const out: ExternalConversationMessage[] = [];
    for (const obj of parseJsonLines(raw)) {
      const payload = obj.payload as Record<string, unknown> | undefined;
      if (obj.type !== 'response_item' || !payload || payload.type !== 'message') continue;
      const role = String(payload.role ?? '');
      if (role !== 'user' && role !== 'assistant') continue;
      const text = textFromUnknown(payload.content).trim();
      if (!text) continue;
      if (looksLikeSystemContext(text)) continue;
      const last = out[out.length - 1];
      if (last && last.role === role && last.text === text) continue;
      out.push({ role, text, timestamp: timestampOf(obj.timestamp) || undefined });
    }
    return out;
  }

  private parseAntigravityMessages(raw: string): ExternalConversationMessage[] {
    const out: ExternalConversationMessage[] = [];
    for (const obj of parseJsonLines(raw)) {
      const type = String(obj.type ?? '');
      const text = textFromUnknown(obj.content).trim();
      if (!text) continue;
      if (type === 'USER_INPUT' && String(obj.source ?? '') === 'USER_EXPLICIT') {
        out.push({
          role: 'user',
          text: text.replace(/<\/?USER_REQUEST>/gi, '').trim(),
          timestamp: timestampOf(obj.created_at) || undefined,
        });
      } else if (type === 'PLANNER_RESPONSE') {
        out.push({
          role: 'assistant',
          text,
          timestamp: timestampOf(obj.created_at) || undefined,
        });
      }
    }
    return out;
  }

  private parseGenericJsonMessages(raw: string): ExternalConversationMessage[] {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return [];
    }
    const messages = Array.isArray(data)
      ? data
      : (data as Record<string, unknown>)?.messages ?? (data as Record<string, unknown>)?.history;
    if (!Array.isArray(messages)) return [];
    const out: ExternalConversationMessage[] = [];
    for (const item of messages) {
      if (!item || typeof item !== 'object') continue;
      const m = item as Record<string, unknown>;
      const roleRaw = String(m.role ?? m.type ?? '');
      const role: ExternalConversationMessage['role'] =
        roleRaw === 'user' || roleRaw === 'human'
          ? 'user'
          : roleRaw === 'assistant' || roleRaw === 'model' || roleRaw === 'gemini'
          ? 'assistant'
          : roleRaw === 'system'
          ? 'system'
          : 'tool';
      const text = textFromUnknown(m.content ?? m.text).trim();
      if (!text) continue;
      out.push({
        role,
        text,
        timestamp: timestampOf(m.timestamp ?? m.createdAt) || undefined,
      });
    }
    return out;
  }

  private async trashPath(trash: ExternalTrashFn, targetPath: string): Promise<void> {
    try {
      const st = fs.lstatSync(targetPath);
      if (st.isSymbolicLink()) return;
    } catch {
      return;
    }
    await trash(targetPath);
  }

  public async deleteConversation(
    id: number,
    options: { deleteWorkFolder?: boolean; workFolder?: string },
    trash: ExternalTrashFn
  ): Promise<{ ok: boolean; message: string; removedWorkFolder?: boolean }> {
    const conversation = this.db.getExternalConversation(id);
    if (!conversation) return { ok: false, message: '对话记录不存在' };
    const workFolder = options.workFolder?.trim() || conversation.projectPath;

    // Validate the work folder before removing the transcript. Otherwise the
    // user loses the chat and still gets "folder protected" with no folder.
    if (options.deleteWorkFolder && workFolder && !this.isSafeWorkFolder(workFolder)) {
      return {
        ok: false,
        message: '对应工作文件夹位于受保护位置（Agent 数据目录/用户主目录），未删除任何内容',
        removedWorkFolder: false,
      };
    }

    if (conversation.sourceFormat === 'workbuddy-sqlite' || conversation.sourceFormat === 'zcode-sqlite') {
      const removed = this.softDeleteDatabaseConversation(conversation);
      if (!removed) {
        return {
          ok: false,
          message: '无法更新该 Agent 的本地数据库（可能正被应用占用），未删除任何内容',
          removedWorkFolder: false,
        };
      }
    }

    const sources = this.sourcesForConversation(conversation);
    for (const source of sources) {
      try {
        await this.trashPath(trash, source);
      } catch (err) {
        return { ok: false, message: `删除源文件失败：${err instanceof Error ? err.message : String(err)}` };
      }
    }
    if (conversation.agentId === 'codex') {
      if (conversation.sourceFormat === 'codex-jsonl') {
        this.archiveCodexThread(conversation.sessionId);
      }
      // Keep a deleted Codex thread from reappearing as an index-only record:
      // hide both the real rollout path and its virtual thread source.
      this.db.hideExternalSource(conversation.sourcePath);
      if (conversation.sessionId) this.db.hideExternalSource(`codex-thread://${conversation.sessionId}`);
    }
    this.db.deleteExternalConversationRecord(id);

    let removedWorkFolder = false;
    if (options.deleteWorkFolder && workFolder) {
      try {
        await this.trashPath(trash, workFolder);
        removedWorkFolder = true;
      } catch (err) {
        return {
          ok: true,
          message: `对话记录已删除，工作文件夹删除失败：${err instanceof Error ? err.message : String(err)}`,
          removedWorkFolder: false,
        };
      }
    }

    const virtual =
      conversation.sourceFormat === 'workbuddy-sqlite' ||
      conversation.sourceFormat === 'zcode-sqlite' ||
      conversation.sourceFormat === 'codex-thread-sqlite';
    return {
      ok: true,
      message: removedWorkFolder
        ? virtual
          ? '对话记录已从本地索引隐藏，工作文件夹已移入回收站'
          : '对话记录与对应工作文件夹已移入回收站'
        : virtual
        ? conversation.sourceFormat === 'codex-thread-sqlite'
          ? '已从 Drawer 隐藏该 Codex 索引记录（Codex 云端线程未删除）'
          : '对话记录已从 Agent 本地数据库删除，抽屉关联已清除'
        : '对话记录已移入回收站，抽屉关联已清除',
      removedWorkFolder,
    };
  }

  private archiveCodexThread(sessionId: string): void {
    if (!sessionId) return;
    const dbPath = homePath('.codex', 'state_5.sqlite');
    if (!fs.existsSync(dbPath)) return;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath);
      const now = Date.now();
      db.prepare(
        'UPDATE threads SET archived = 1, archived_at = ?, updated_at = ?, updated_at_ms = ? WHERE id = ?'
      ).run(now, Math.floor(now / 1000), now, sessionId);
    } catch {
      // The rollout file is already removed and hidden in Drawer; a locked
      // Codex DB must not block the cleanup result.
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  private softDeleteDatabaseConversation(conversation: ExternalConversation): boolean {
    const now = Date.now();
    const dbPath =
      conversation.sourceFormat === 'workbuddy-sqlite'
        ? homePath('.workbuddy', 'workbuddy.db')
        : homePath('.zcode', 'cli', 'db', 'db.sqlite');
    if (!fs.existsSync(dbPath)) return false;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath);
      const result =
        conversation.sourceFormat === 'workbuddy-sqlite'
          ? db
              .prepare('UPDATE sessions SET deleted_at = ?, updated_at = ? WHERE id = ?')
              .run(now, now, conversation.sessionId)
          : db
              .prepare('UPDATE session SET time_deleted = ?, time_updated = ? WHERE id = ?')
              .run(now, now, conversation.sessionId);
      return Number(result.changes ?? 0) > 0;
    } catch {
      return false;
    } finally {
      try {
        db?.close();
      } catch {
        // ignore
      }
    }
  }

  private sourcesForConversation(conversation: ExternalConversation): string[] {
    if (
      conversation.sourceFormat === 'workbuddy-sqlite' ||
      conversation.sourceFormat === 'zcode-sqlite' ||
      conversation.sourceFormat === 'codex-thread-sqlite'
    ) {
      return [];
    }
    const out: string[] = [conversation.sourcePath];
    if (conversation.sourceFormat === 'antigravity-jsonl') {
      const marker = `${path.sep}brain${path.sep}`;
      const idx = conversation.sourcePath.indexOf(marker);
      if (idx >= 0 && conversation.sessionId) {
        const brainRoot = conversation.sourcePath.slice(0, idx + marker.length) + conversation.sessionId;
        out.push(brainRoot);
        const agentDir = path.dirname(path.dirname(brainRoot));
        for (const suffix of ['.db', '.db-wal', '.db-shm']) {
          out.push(path.join(agentDir, 'conversations', `${conversation.sessionId}${suffix}`));
        }
      }
    }
    return Array.from(new Set(out));
  }

  public isSafeWorkFolder(folder: string): boolean {
    const resolved = path.resolve(folder).replace(/[\\/]+$/, '');
    if (!/^[A-Za-z]:\\/.test(resolved)) return false;
    const home = path.resolve(os.homedir()).toLowerCase();
    const lower = resolved.toLowerCase();
    if (lower === home) return false;
    if (lower === path.dirname(home).toLowerCase()) return false;
    if (/^[a-z]:$/i.test(resolved)) return false;
    if (/[\\/](windows|program files|program files \(x86\)|programdata)([\\/]|$)/i.test(resolved)) return false;
    if (/[\\/]users([\\/]|$)/i.test(resolved) && resolved.split(/[\\/]/).filter(Boolean).length <= 2) return false;

    const protectedRoots = [
      ...KNOWN_AGENT_ROOTS.flatMap((def) => def.roots),
      ...WORK_ROOTS,
      ...APP_PROJECT_ROOTS,
    ].map((p) => path.resolve(p).toLowerCase());
    const workRoots = WORK_ROOTS.map((p) => path.resolve(p).toLowerCase());
    const underWorkRoot = workRoots.some((root) => lower.startsWith(`${root}${path.sep}`));

    for (const root of protectedRoots) {
      // Exact roots and ancestors of roots (e.g. Documents is an ancestor of
      // Documents\\Codex) are never valid work folders.
      if (lower === root || root.startsWith(`${lower}${path.sep}`)) return false;
    }

    // Never delete something inside an agent's own data directory. The only
    // exceptions are the explicit project workspace roots (Antigravity scratch,
    // Qoder workspace) which are also listed in WORK_ROOTS.
    const underAgentRoot = KNOWN_AGENT_ROOTS.some((def) =>
      def.roots.some((root) => lower.startsWith(`${path.resolve(root).toLowerCase()}${path.sep}`))
    );
    if (underAgentRoot && !underWorkRoot) return false;

    const shellDirs = new Set(['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos', 'appdata', 'onedrive']);
    if (path.dirname(lower) === home && shellDirs.has(path.basename(lower))) return false;

    if (/[\\/]\.(claude|codex|gemini|cline|cursor)([\\/]|$)/i.test(resolved) && !underWorkRoot) {
      return false;
    }
    return true;
  }

  private safeSubdirs(root: string): string[] {
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.isSymbolicLink())
        .map((e) => path.join(root, e.name));
    } catch {
      return [];
    }
  }

  private safeFiles(root: string): string[] {
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isFile() && !e.isSymbolicLink())
        .map((e) => path.join(root, e.name));
    } catch {
      return [];
    }
  }
}
