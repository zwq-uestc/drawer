import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  JunkAgentGroup,
  JunkCleanResult,
  JunkInventory,
  JunkItem,
} from '../../shared/types';

export type JunkTrashFn = (targetPath: string) => Promise<void>;

interface AgentRootDef {
  id: string;
  name: string;
  roots: string[];
}

function homePath(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}

/** Agent software whose local data lives under the user profile. */
export const KNOWN_AGENT_ROOTS: AgentRootDef[] = [
  { id: 'claude-code', name: 'Claude Code', roots: [homePath('.claude')] },
  { id: 'codex', name: 'Codex', roots: [homePath('.codex'), homePath('AppData', 'Roaming', 'Codex')] },
  {
    id: 'antigravity',
    name: 'Antigravity',
    roots: [homePath('.gemini', 'antigravity'), homePath('.gemini', 'antigravity-zh'), homePath('.gemini', 'agy-probe'), homePath('AppData', 'Roaming', 'Antigravity')],
  },
  { id: 'cursor', name: 'Cursor', roots: [homePath('.cursor'), homePath('AppData', 'Roaming', 'Cursor')] },
  { id: 'windsurf', name: 'Windsurf', roots: [homePath('.windsurf'), homePath('AppData', 'Roaming', 'Windsurf')] },
  {
    id: 'trae',
    name: 'Trae',
    roots: [homePath('.trae'), homePath('.trae-cn'), homePath('AppData', 'Roaming', 'Trae'), homePath('AppData', 'Roaming', 'Trae CN')],
  },
  {
    id: 'qoder',
    name: 'Qoder',
    roots: [
      homePath('.qoder'),
      homePath('.qoder-cli'),
      homePath('.qoder-cn'),
      homePath('.qoderwork'),
      homePath('.qoderworkcn'),
      homePath('AppData', 'Roaming', 'Qoder'),
      homePath('AppData', 'Roaming', 'QoderCN'),
    ],
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy',
    roots: [homePath('.codebuddy'), homePath('.codebuddycn'), homePath('AppData', 'Roaming', 'CodeBuddy'), homePath('AppData', 'Roaming', 'CodeBuddy CN')],
  },
  { id: 'cline', name: 'Cline', roots: [homePath('.cline')] },
  { id: 'pi', name: 'Pi', roots: [homePath('.pi')] },
  { id: 'workbuddy', name: 'WorkBuddy', roots: [homePath('.workbuddy'), homePath('.workbuddy-ai'), homePath('AppData', 'Roaming', 'WorkBuddy')] },
  { id: 'deepai', name: 'DeepAI Code', roots: [homePath('.deepai-code'), homePath('AppData', 'Roaming', 'deepai-code-v2')] },
  { id: 'grok', name: 'Grok', roots: [homePath('.grok'), homePath('.grokbot'), homePath('AppData', 'Roaming', 'Grok Bot')] },
  { id: 'minimax', name: 'MiniMax', roots: [homePath('.minimax-agent-cn'), homePath('AppData', 'Roaming', 'MiniMax')] },
  { id: 'opencode', name: 'OpenCode', roots: [homePath('.opencode')] },
  { id: 'quickwork', name: 'QuickWork', roots: [homePath('.quickwork'), homePath('AppData', 'Roaming', 'quickwork')] },
  { id: 'shuncode', name: 'ShunCode', roots: [homePath('.shuncode'), homePath('.shuncode-shared')] },
  { id: 'thinkreader', name: 'ThinkReader', roots: [homePath('.thinkreader'), homePath('Documents', 'ThinkReader Libraries')] },
  { id: 'zcode', name: 'ZCode', roots: [homePath('.zcode'), homePath('.xparse-cli')] },
  { id: 'croli', name: 'Croli', roots: [homePath('.croli'), homePath('AppData', 'Roaming', 'Croli')] },
  { id: 'cc-switch', name: 'CC Switch', roots: [homePath('.cc-switch'), homePath('.cc-desktop-switch'), homePath('AppData', 'Roaming', 'com.ccswitch.desktop')] },
  {
    id: 'agent-tools',
    name: 'Agent 工具链',
    roots: [
      homePath('.agent-browser'),
      homePath('.agent-web-search'),
      homePath('.ai_completion'),
      homePath('.antigravity_tools'),
      homePath('.knowledge-center-context'),
      homePath('.sheetagent'),
      homePath('.redskill'),
      homePath('.cue'),
      homePath('.qmind'),
      homePath('.hai-connect'),
      homePath('.uuyc-mux'),
    ],
  },
];

const SAFE_JUNK_DIRS = new Set([
  'cache',
  'caches',
  '.cache',
  'gpucache',
  'code cache',
  'cacheddata',
  'cachelogs',
  'logs',
  'log',
  'tmp',
  'temp',
  'crashdumps',
  'crashpad',
  'crash reports',
  'blob_storage',
  'dawncache',
  'shadercache',
  'browser_sandbox',
  'sandbox',
  '.sandbox',
  '.sandbox-bin',
  '.tmp',
  'telemetry',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.tox',
]);

const JUNK_DIR_NAMES = new Set([
  ...SAFE_JUNK_DIRS,
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  '.next',
  '.turbo',
  '.parcel-cache',
  'coverage',
  'playwright-report',
  'test-results',
]);

const JUNK_FILE_RE = /(\.(log|tmp|temp|bak|old|dmp|tsbuildinfo|crdownload|part)$|\.bak[-.][^\\/]*$|^thumbs\.db$|^\.ds_store$|^npm-debug\.log$|^core\.\d+$)/i;

// Installed IDE extensions / bundled runtimes are agent software, not work
// residue. Walking them would add hundreds of thousands of library files and
// make the inventory slow without producing anything the user should delete.
const SKIP_SCAN_DIRS = new Set([
  'extensions',
  'plugins',
  'marketplaces',
  'builtin',
  'lib',
  'bin',
  'vendor',
  'site-packages',
  'dist-packages',
  'binaries',
  'skills',
  'tools',
  '.git',
  '.svn',
]);

const PROTECTED_DIR_NAMES = new Set(['.sandbox', '.sandbox-bin']);

function drawerProjectRoot(dir: string): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string };
    return pkg.name === 'drawer' ? path.resolve(dir) : null;
  } catch {
    return null;
  }
}

export const APP_PROJECT_ROOTS = Array.from(
  new Set(
    [process.cwd(), path.resolve(__dirname, '..'), path.dirname(process.execPath)]
      .filter((dir) => drawerProjectRoot(dir))
      .map((dir) => path.resolve(dir).toLowerCase())
  )
);

export function isAppProjectPath(target: string): boolean {
  const lower = path.resolve(target).toLowerCase();
  return APP_PROJECT_ROOTS.some((root) => lower === root || lower.startsWith(`${root}${path.sep}`));
}

function isConversationStorePath(lowerPath: string): boolean {
  return /[\\/]brain[\\/][^\\/]+[\\/]\.system_generated([\\/]|$)/.test(lowerPath);
}

export const WORK_ROOTS = [
  homePath('.gemini', 'antigravity', 'scratch'),
  homePath('.gemini', 'antigravity-zh', 'scratch'),
  homePath('Documents', 'Codex'),
  homePath('Documents', 'Claude'),
  homePath('Documents', 'Qoder'),
  homePath('Documents', 'Trae-CN'),
  homePath('WorkBuddy'),
  homePath('.qoderworkcn', 'workspace'),
];

interface Measured {
  bytes: number;
  files: number;
  lastModified: number;
  truncated: boolean;
}

const MAX_MEASURE_FILES = 60000;
const MAX_SCAN_ENTRIES = 180000;

function safeLstat(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function yieldImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

async function measurePath(target: string, maxFiles = MAX_MEASURE_FILES): Promise<Measured> {
  let bytes = 0;
  let files = 0;
  let lastModified = 0;
  let truncated = false;
  let ops = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: target, depth: 0 }];
  while (stack.length > 0) {
    if (files >= maxFiles) {
      truncated = true;
      break;
    }
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++ops % 250 === 0) await yieldImmediate();
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (current.depth < 24) stack.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const st = safeLstat(path.join(current.dir, entry.name));
      if (!st) continue;
      bytes += st.size;
      files++;
      if (st.mtimeMs > lastModified) lastModified = st.mtimeMs;
      if (files >= maxFiles) {
        truncated = true;
        break;
      }
    }
  }
  return { bytes, files, lastModified, truncated };
}

function classifyJunkDir(name: string): { kind: JunkItem['kind']; safe: boolean; note: string } | null {
  const lower = name.toLowerCase();
  if (!JUNK_DIR_NAMES.has(lower)) return null;
  if (lower === 'node_modules') {
    return { kind: 'build', safe: false, note: '依赖目录：删除后项目需重新安装依赖' };
  }
  if (['dist', 'build', 'out', 'target', '.next', '.turbo', '.parcel-cache', 'coverage', 'playwright-report', 'test-results'].includes(lower)) {
    return { kind: 'build', safe: false, note: '构建产物：可重新生成，删除前确认项目状态' };
  }
  if (['logs', 'log'].includes(lower)) return { kind: 'log', safe: true, note: '运行日志，可安全清理' };
  if (['tmp', 'temp', '.tmp'].includes(lower)) return { kind: 'temp', safe: true, note: '临时文件，可安全清理' };
  if (['sandbox', '.sandbox', '.sandbox-bin', 'browser_sandbox'].includes(lower)) {
    return { kind: 'sandbox', safe: true, note: 'Agent 沙箱/浏览器运行缓存' };
  }
  if (['__pycache__', '.pytest_cache', '.mypy_cache', '.tox'].includes(lower)) {
    return { kind: 'cache', safe: true, note: 'Python 缓存，可安全清理' };
  }
  return { kind: 'cache', safe: SAFE_JUNK_DIRS.has(lower), note: '缓存目录，可安全清理' };
}

function classifyJunkFile(name: string): { kind: JunkItem['kind']; safe: boolean; note: string } | null {
  if (!JUNK_FILE_RE.test(name)) return null;
  if (/\.bak$/i.test(name)) return { kind: 'temp', safe: true, note: '旧备份文件' };
  if (/\.dmp$/i.test(name)) return { kind: 'log', safe: true, note: '崩溃转储文件' };
  return { kind: 'log', safe: true, note: '日志/临时文件' };
}

export interface ScanAgentOptions {
  skipPaths?: Set<string>;
}

export async function scanAgentRoot(
  agentId: string,
  agentName: string,
  root: string,
  options: ScanAgentOptions = {}
): Promise<{ group: JunkAgentGroup; junkBytes: number }> {
  const items: JunkItem[] = [];
  let totalBytes = 0;
  let fileCount = 0;
  let entriesSeen = 0;

  const addItem = (
    targetPath: string,
    name: string,
    kind: JunkItem['kind'],
    safe: boolean,
    note: string,
    measured: Measured
  ) => {
    items.push({
      id: targetPath.toLowerCase(),
      agentId,
      agentName,
      path: targetPath,
      name,
      kind,
      sizeBytes: measured.bytes,
      fileCount: measured.files,
      lastModified: measured.lastModified,
      safe,
      note,
    });
  };

  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (stack.length > 0 && entriesSeen < MAX_SCAN_ENTRIES) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      entriesSeen++;
      if (entriesSeen % 250 === 0) await yieldImmediate();
      if (entriesSeen >= MAX_SCAN_ENTRIES) break;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        const lowerFull = path.resolve(full).toLowerCase();
        if (SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) continue;
        if (options.skipPaths?.has(lowerFull)) continue;
        if (isConversationStorePath(lowerFull) || PROTECTED_DIR_NAMES.has(entry.name.toLowerCase())) {
          const measured = await measurePath(full);
          totalBytes += measured.bytes;
          fileCount += measured.files;
          continue;
        }
        const cls = classifyJunkDir(entry.name);
        if (cls) {
          const measured = await measurePath(full);
          totalBytes += measured.bytes;
          fileCount += measured.files;
          addItem(full, entry.name, cls.kind, cls.safe, cls.note, measured);
          continue;
        }
        let childCount = 0;
        try {
          childCount = fs.readdirSync(full).length;
        } catch {
          childCount = 1;
        }
        if (childCount === 0) {
          const measured = { bytes: 0, files: 0, lastModified: 0, truncated: false };
          addItem(full, entry.name, 'empty', false, '空目录（谨慎：可能是 Agent 运行时目录）', measured);
          continue;
        }
        if (current.depth < 12) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      entriesSeen++;
      const st = safeLstat(full);
      if (!st) continue;
      fileCount++;
      totalBytes += st.size;
      const cls = classifyJunkFile(entry.name);
      if (cls) {
        addItem(
          full,
          entry.name,
          cls.kind,
          cls.safe,
          cls.note,
          { bytes: st.size, files: 1, lastModified: st.mtimeMs, truncated: false }
        );
      }
    }
  }

  const junkBytes = items.reduce((sum, item) => sum + item.sizeBytes, 0);
  return {
    group: {
      agentId,
      agentName,
      rootPath: root,
      totalBytes,
      dataBytes: Math.max(0, totalBytes - junkBytes),
      fileCount,
      items: items.sort((a, b) => b.sizeBytes - a.sizeBytes),
    },
    junkBytes,
  };
}

function subdirsOf(root: string): string[] {
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => path.join(root, e.name));
  } catch {
    return [];
  }
}

export class JunkInventoryService {
  private cachedInventory: JunkInventory | null = null;
  private cachedAt = 0;
  private inflightScan: Promise<JunkInventory> | null = null;

  constructor(
    private rootPath = os.homedir(),
    private extraAgentRoots: AgentRootDef[] = []
  ) {}

  private allAgentRoots(): AgentRootDef[] {
    return [...KNOWN_AGENT_ROOTS, ...this.extraAgentRoots];
  }

  public async scan(forceRefresh = false): Promise<JunkInventory> {
    if (!forceRefresh && this.cachedInventory && Date.now() - this.cachedAt < 5 * 60 * 1000) {
      return this.cachedInventory;
    }
    if (this.inflightScan) return this.inflightScan;
    this.inflightScan = this.doScan().finally(() => {
      this.inflightScan = null;
    });
    return this.inflightScan;
  }

  private async doScan(): Promise<JunkInventory> {
    const root = path.resolve(this.rootPath);
    const groups: JunkAgentGroup[] = [];
    let totalBytes = 0;
    let junkBytes = 0;
    let fileCount = 0;

    const workSkip = new Set(WORK_ROOTS.map((p) => path.resolve(p).toLowerCase()));

    const rootLower = root.toLowerCase();
    for (const def of this.allAgentRoots()) {
      const roots = def.roots.filter((p) => {
        if (!fs.existsSync(p)) return false;
        const pl = path.resolve(p).toLowerCase();
        return pl === rootLower || pl.startsWith(`${rootLower}${path.sep}`);
      });
      if (roots.length === 0) continue;
      let merged: JunkAgentGroup | null = null;
      for (const agentRoot of roots) {
        const { group } = await scanAgentRoot(def.id, def.name, agentRoot, { skipPaths: workSkip });
        if (!merged) {
          merged = group;
        } else {
          merged.items.push(...group.items);
          merged.totalBytes += group.totalBytes;
          merged.dataBytes += group.dataBytes;
          merged.fileCount += group.fileCount;
        }
        await yieldImmediate();
      }
      if (!merged) continue;
      merged.items.sort((a, b) => b.sizeBytes - a.sizeBytes);
      groups.push(merged);
      totalBytes += merged.totalBytes;
      fileCount += merged.fileCount;
      junkBytes += merged.items
        .filter((i) => i.kind !== 'work')
        .reduce((sum, item) => sum + item.sizeBytes, 0);
    }

    // Agent-created working folders, grouped separately so they can be removed
    // deliberately (never as part of a blanket cache cleanup).
    const workItems: JunkItem[] = [];
    const seenWork = new Set<string>();
    const addWork = async (dir: string) => {
      const resolved = path.resolve(dir);
      const lower = resolved.toLowerCase();
      if (APP_PROJECT_ROOTS.some((root) => lower === root || root.startsWith(`${lower}${path.sep}`))) return;
      if (seenWork.has(lower)) return;
      if (!fs.existsSync(resolved)) return;
      const st = safeLstat(resolved);
      if (!st || !st.isDirectory()) return;
      seenWork.add(lower);
      const measured = await measurePath(resolved);
      workItems.push({
        id: lower,
        agentId: 'agent-workspaces',
        agentName: 'Agent 工作文件夹',
        path: resolved,
        name: path.basename(resolved),
        kind: 'work',
        sizeBytes: measured.bytes,
        fileCount: measured.files,
        lastModified: measured.lastModified,
        safe: false,
        note: 'Agent 生成的工程/工作目录，删除会移除实际文件',
      });
    };

    for (const workRoot of WORK_ROOTS) {
      if (!fs.existsSync(workRoot)) continue;
      for (const dir of subdirsOf(workRoot)) {
        if (workRoot === path.join(os.homedir(), 'Documents', 'ThinkReader Libraries')) continue;
        await addWork(dir);
      }
    }

    if (workItems.length > 0) {
      const group: JunkAgentGroup = {
        agentId: 'agent-workspaces',
        agentName: 'Agent 工作文件夹',
        rootPath: root,
        totalBytes: workItems.reduce((sum, i) => sum + i.sizeBytes, 0),
        dataBytes: 0,
        fileCount: workItems.reduce((sum, i) => sum + i.fileCount, 0),
        items: workItems.sort((a, b) => b.sizeBytes - a.sizeBytes),
      };
      groups.push(group);
      totalBytes += group.totalBytes;
      fileCount += group.fileCount;
    }

    // Stray junk directly in the user profile root.
    const homeItems: JunkItem[] = [];
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) continue;
        const cls = classifyJunkFile(entry.name);
        if (!cls) continue;
        const full = path.join(root, entry.name);
        const st = safeLstat(full);
        if (!st) continue;
        homeItems.push({
          id: full.toLowerCase(),
          agentId: 'user-home',
          agentName: '用户目录散落垃圾',
          path: full,
          name: entry.name,
          kind: cls.kind,
          sizeBytes: st.size,
          fileCount: 1,
          lastModified: st.mtimeMs,
          safe: cls.safe,
          note: cls.note,
        });
        totalBytes += st.size;
        junkBytes += st.size;
        fileCount++;
      }
    } catch {
      // ignore
    }
    if (homeItems.length > 0) {
      groups.push({
        agentId: 'user-home',
        agentName: '用户目录散落垃圾',
        rootPath: root,
        totalBytes: homeItems.reduce((sum, i) => sum + i.sizeBytes, 0),
        dataBytes: 0,
        fileCount: homeItems.length,
        items: homeItems,
      });
    }

    groups.sort((a, b) => b.totalBytes - a.totalBytes);
    const result: JunkInventory = {
      rootPath: root,
      scannedAt: new Date().toISOString(),
      totalBytes,
      junkBytes,
      fileCount,
      groups,
    };
    this.cachedInventory = result;
    this.cachedAt = Date.now();
    return result;
  }

  public async clean(paths: string[], trash: JunkTrashFn): Promise<JunkCleanResult> {
    this.cachedInventory = null;
    const root = path.resolve(this.rootPath).toLowerCase();
    const unique = Array.from(new Set(paths.map((p) => path.resolve(p)))).sort(
      (a, b) => a.length - b.length
    );
    const selected: string[] = [];
    for (const p of unique) {
      if (selected.some((parent) => p.toLowerCase().startsWith(`${parent.toLowerCase()}${path.sep}`))) continue;
      selected.push(p);
    }

    let cleaned = 0;
    let freedBytes = 0;
    const errors: string[] = [];
    for (const target of selected) {
      const check = this.isCleanable(target, root);
      if (!check.ok) {
        errors.push(`${target}：${check.reason}`);
        continue;
      }
      const measured = await measurePath(target);
      try {
        await trash(target);
        cleaned++;
        freedBytes += measured.bytes;
      } catch (err) {
        errors.push(`${target}：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { ok: errors.length === 0, cleaned, freedBytes, errors };
  }

  private isCleanable(target: string, rootLower: string): { ok: boolean; reason?: string } {
    const resolved = path.resolve(target);
    const lower = resolved.toLowerCase();
    if (
      isAppProjectPath(resolved) ||
      APP_PROJECT_ROOTS.some((root) => root.startsWith(`${lower}${path.sep}`))
    ) {
      return { ok: false, reason: '不能清理正在运行的 Drawer 程序目录或其上级目录' };
    }
    if (lower === rootLower) return { ok: false, reason: '不能清理用户主目录本身' };
    if (!lower.startsWith(`${rootLower}${path.sep}`)) return { ok: false, reason: '不在用户目录范围内' };
    if (path.basename(lower).startsWith('.')) {
      // Dot directories are allowed only when they are a known junk folder or
      // beneath a known agent root; never delete .claude/.codex themselves.
      if (this.allAgentRoots().some((def) => def.roots.some((r) => path.resolve(r).toLowerCase() === lower))) {
        return { ok: false, reason: '不能删除 Agent 的根数据目录' };
      }
    }
    const st = safeLstat(resolved);
    if (!st) return { ok: false, reason: '路径不存在' };
    if (st.isSymbolicLink()) return { ok: false, reason: '不处理符号链接' };

    const underAgentRoot = this.allAgentRoots().some((def) =>
      def.roots.some((agentRoot) => {
        const al = path.resolve(agentRoot).toLowerCase();
        return lower.startsWith(`${al}${path.sep}`);
      })
    );
    const underWorkRoot = WORK_ROOTS.some((workRoot) => {
      const wl = path.resolve(workRoot).toLowerCase();
      return lower.startsWith(`${wl}${path.sep}`);
    });

    if (st.isDirectory()) {
      const base = path.basename(resolved).toLowerCase();
      if (isConversationStorePath(lower) || PROTECTED_DIR_NAMES.has(base)) {
        return { ok: false, reason: '这是 Agent 对话/沙箱运行数据，不在清理范围' };
      }
      if (underAgentRoot && JUNK_DIR_NAMES.has(base)) return { ok: true };
      if (underWorkRoot) return { ok: true };
      if (underAgentRoot) {
        try {
          if (fs.readdirSync(resolved).length === 0) return { ok: true };
        } catch {
          // ignore
        }
      }
      return { ok: false, reason: '不是 Agent 目录下可识别的缓存/临时目录' };
    }

    if (
      st.isFile() &&
      JUNK_FILE_RE.test(path.basename(resolved)) &&
      (underAgentRoot || path.dirname(lower) === rootLower)
    ) {
      return { ok: true };
    }
    return { ok: false, reason: '不是 Agent 目录下可识别的垃圾文件' };
  }
}
