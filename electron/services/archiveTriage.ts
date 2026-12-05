import path from 'node:path';
import type { FileCategory, IndexedFile, ProjectCandidate } from '../../shared/types';

/**
 * Toolchains, dependency caches and OS/vendor folders that are technically
 * "unarchived files" but are never worth putting into a work drawer.
 * Kept deliberately path-based: a user project may legitimately contain .h/.idl/.exe etc.
 */
const NOISE_PATH_COMPONENTS = new Set([
  'msys64',
  'msys32',
  'msy32',
  'mingw64',
  'ucrt64',
  'clang64',
  'clangarm64',
  'miniforge3',
  'miniconda3',
  'anaconda3',
  'site-packages',
  'dist-packages',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.git',
  '.svn',
  '.hg',
  '.next',
  '.nuxt',
  '.vite',
  '.turbo',
  '.gradle',
  '.nuget',
  '.cargo',
  '.rustup',
  'win-unpacked',
  'windowsapps',
  'winsxs',
  'driverstore',
  'system volume information',
  '$recycle.bin',
  'programdata',
  'program files',
  'program files (x86)',
  'windows',
  'appdata',
]);

const NOISE_PATH_PATTERNS: RegExp[] = [
  /[\\/]cargo[\\/]registry[\\/]/i,
  /[\\/]go[\\/]pkg[\\/](?:mod|sumdb)[\\/]/i,
  /[\\/]rustup[\\/]toolchains[\\/]/i,
  /[\\/]resources[\\/]app(?:[\\/]|$)/i,
  /[\\/]lib[\\/]python\d+(?:\.\d+)?[\\/]/i,
  /[\\/]lib[\\/](?:site|dist)-packages[\\/]/i,
  /[\\/]temp_(?:edge|chrome|firefox)_?prof/i,
  /[\\/]\.vscode[\\/]extensions[\\/]/i,
  /[\\/]\.cursor[\\/]extensions[\\/]/i,
  /[\\/]\.windsurf[\\/]extensions[\\/]/i,
  /[\\/]packages[\\/]python-(?:code|debugpy|jedi)/i,
];

const NOISE_EXTENSIONS = new Set([
  '.a',
  '.o',
  '.obj',
  '.lib',
  '.dll',
  '.exe',
  '.pdb',
  '.ilk',
  '.exp',
  '.pyc',
  '.pyo',
  '.class',
  '.jar',
  '.whl',
  '.msi',
  '.cab',
  '.sys',
  '.drv',
  '.so',
  '.dylib',
]);

const NOISE_ROOT_HINTS = [
  'msys64',
  'msys32',
  'msy32',
  'mingw64',
  'ucrt64',
  'clang64',
  'miniforge3',
  'miniconda3',
  'anaconda3',
  'node_modules',
  'cargo\\registry',
  'resources\\app',
  'site-packages',
  'dist-packages',
];

export function parseCsvList(value?: string): string[] {
  if (!value) return [];
  return value
    .split(/[,，;；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface UnarchivedNoiseInfo {
  noise: boolean;
  reason: string;
  root: string;
}

function shortRoot(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean);
  return parts.slice(0, Math.min(parts.length, 3)).join('\\');
}

function matchesNoiseRootHint(lowerPath: string): boolean {
  if (NOISE_ROOT_HINTS.some((hint) => lowerPath.includes(`\\${hint}\\`) || lowerPath.endsWith(`\\${hint}`))) {
    return true;
  }
  return NOISE_PATH_PATTERNS.some((re) => re.test(lowerPath));
}

export function classifyUnarchivedNoise(file: Pick<IndexedFile, 'path' | 'name' | 'fileType'>): UnarchivedNoiseInfo {
  const lower = file.path.toLowerCase();
  const parts = lower.split(/[\\/]+/).filter(Boolean);
  const noisyComponent = parts.find((p) => NOISE_PATH_COMPONENTS.has(p));
  const ext = path.extname(file.name || file.path).toLowerCase();

  if (noisyComponent) {
    return {
      noise: true,
      reason: `工具链/依赖目录（${noisyComponent}）`,
      root: shortRoot(file.path),
    };
  }
  if (matchesNoiseRootHint(lower)) {
    return {
      noise: true,
      reason: '工具链/依赖目录',
      root: shortRoot(file.path),
    };
  }
  if (NOISE_EXTENSIONS.has(ext)) {
    return {
      noise: true,
      reason: `编译产物/二进制（${ext}）`,
      root: shortRoot(file.path),
    };
  }
  return { noise: false, reason: '', root: shortRoot(file.path) };
}

export interface UnarchivedGroup {
  path: string;
  name: string;
  fileCount: number;
  latestMtime: number;
  latest: string;
  types: Array<{ type: FileCategory; count: number }>;
  samples: string[];
  isProject: boolean;
  markers: string[];
}

function normalizeSlashes(p: string): string {
  return p.replace(/\//g, '\\').replace(/\\+$/, '');
}

/**
 * Group unarchived work files into meaningful clusters:
 * - files inside a known project candidate are grouped under that project root;
 * - remaining files are grouped by their immediate parent directory.
 */
export function groupUnarchivedFiles(
  files: IndexedFile[],
  candidates: ProjectCandidate[],
  limit = 60,
  offset = 0,
  sort: 'count' | 'recent' = 'count'
): { groups: UnarchivedGroup[]; totalGroups: number } {
  const candidatePrefixes = [...candidates]
    .filter((c) => c.path && c.path.length > 3)
    .sort((a, b) => b.path.length - a.path.length)
    .map((c) => ({
      prefix: `${normalizeSlashes(c.path).toLowerCase()}\\`,
      exact: normalizeSlashes(c.path).toLowerCase(),
      candidate: c,
    }));

  const map = new Map<string, UnarchivedGroup>();

  for (const f of files) {
    const lowerPath = normalizeSlashes(f.path).toLowerCase();
    const matched = candidatePrefixes.find(
      (c) => lowerPath === c.exact || lowerPath.startsWith(c.prefix)
    );

    const key = matched ? matched.exact : normalizeSlashes(f.dirPath).toLowerCase();
    const groupPath = matched ? normalizeSlashes(matched.candidate.path) : normalizeSlashes(f.dirPath);
    const name = matched
      ? matched.candidate.name
      : path.basename(groupPath) || groupPath;

    let group = map.get(key);
    if (!group) {
      group = {
        path: groupPath,
        name,
        fileCount: 0,
        latestMtime: 0,
        latest: '',
        types: [],
        samples: [],
        isProject: Boolean(matched),
        markers: matched?.candidate.markers ?? [],
      };
      map.set(key, group);
    }
    group.fileCount++;
    if (f.mtime > group.latestMtime) group.latestMtime = f.mtime;
    if (group.samples.length < 5) group.samples.push(f.name);
    const typeEntry = group.types.find((t) => t.type === f.fileType);
    if (typeEntry) typeEntry.count++;
    else group.types.push({ type: f.fileType, count: 1 });
  }

  const groups = Array.from(map.values()).map((g) => ({
    ...g,
    latest: g.latestMtime ? new Date(g.latestMtime).toISOString().slice(0, 10) : '',
    types: g.types.sort((a, b) => b.count - a.count).slice(0, 4),
  }));

  groups.sort((a, b) =>
    sort === 'recent'
      ? b.latestMtime - a.latestMtime || b.fileCount - a.fileCount
      : b.fileCount - a.fileCount || b.latestMtime - a.latestMtime
  );
  return {
    groups: groups.slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit)),
    totalGroups: groups.length,
  };
}

export function summarizeNoise(files: IndexedFile[]): {
  count: number;
  roots: Array<{ root: string; count: number }>;
  reasons: Array<{ reason: string; count: number }>;
} {
  const roots = new Map<string, number>();
  const reasons = new Map<string, number>();
  let count = 0;
  for (const f of files) {
    const info = classifyUnarchivedNoise(f);
    if (!info.noise) continue;
    count++;
    roots.set(info.root, (roots.get(info.root) ?? 0) + 1);
    reasons.set(info.reason, (reasons.get(info.reason) ?? 0) + 1);
  }
  return {
    count,
    roots: Array.from(roots.entries())
      .map(([root, c]) => ({ root, count: c }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8),
    reasons: Array.from(reasons.entries())
      .map(([reason, c]) => ({ reason, count: c }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };
}

const BROAD_USER_DIRS = new Set([
  'desktop',
  'documents',
  'downloads',
  'pictures',
  'videos',
  'music',
  'onedrive',
  '桌面',
  '文档',
  '下载',
  '图片',
  '视频',
  '音乐',
]);

/**
 * Guard against a single "archive the folder" action swallowing a whole user
 * profile / desktop / drive. Returns a human-readable reason when the folder is
 * too broad to archive as one virtual folder item.
 */
export function checkBroadArchiveFolder(
  folderPath: string,
  options: {
    watchedRoots?: string[];
    unarchivedCountUnderFolder?: number;
    maxFiles?: number;
  } = {}
): string | null {
  const resolved = path.resolve(folderPath);
  const parts = resolved.split(/[\\/]+/).filter(Boolean);
  const base = path.basename(resolved).toLowerCase();
  const maxFiles = options.maxFiles ?? 2500;

  if (/^[a-z]:$/i.test(resolved.replace(/[\\/]+$/, '')) || parts.length <= 1) {
    return '不能把整个盘符或盘符根目录归档为一个抽屉';
  }
  if (
    parts.length === 2 &&
    /^(?:users|windows|program files(?: \(x86\))?|programdata|appdata)$/i.test(parts[1])
  ) {
    return `「${path.basename(resolved)}」是系统/用户公共目录，范围过大`;
  }
  if (parts.length === 3 && /^users$/i.test(parts[1])) {
    return '不能把整个用户主目录归档为一个抽屉，请选择具体的项目/主题子目录';
  }
  if (BROAD_USER_DIRS.has(base)) {
    return `「${path.basename(resolved)}」是范围过大的通用目录，请选择其中具体的项目子目录，或按文件关键词/类型精确归档`;
  }
  if (
    (options.watchedRoots ?? []).some(
      (root) => path.resolve(root).toLowerCase() === resolved.toLowerCase()
    )
  ) {
    return '不能归档整个已授权扫描根目录，请选择更具体的子目录';
  }
  if ((options.unarchivedCountUnderFolder ?? 0) > maxFiles) {
    return `该目录下仍有 ${options.unarchivedCountUnderFolder} 个未归档文件，范围过大；请选择更具体的项目子目录或按文件筛选`;
  }
  return null;
}
