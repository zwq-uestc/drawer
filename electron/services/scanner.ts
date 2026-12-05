import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { DriveInfo, ScanProgressEvent, StorageFootprint } from '../../shared/types';
import { type DrawerDatabase, extractDrive } from '../db/database';
import { classifyFile, extractFileText, isSensitiveFile } from './extractor';

const PROJECT_MARKER_FILES = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'cmakelists.txt',
  'composer.json',
  'pubspec.yaml',
  'gemfile',
  'manage.py',
  'tsconfig.json',
  'vite.config.ts',
  'vite.config.js',
  'next.config.js',
  'next.config.mjs',
  'dockerfile',
]);

const PROJECT_MARKER_DIRS = new Set(['.git', '.svn', '.hg']);

const AGENT_DOT_DIRS_ALLOW = new Set([
  '.gemini',
  '.codex',
  '.claude',
  '.cursor',
  '.antigravity',
  '.windsurf',
  '.workspace',
  '.projects',
]);

// Subfolders inside .gemini / agent config dirs that are internal logs/caches/brains rather than user projects
const AGENT_INTERNAL_SKIP_DIRS = new Set([
  'brain',
  'logs',
  'builtin',
  'mcp',
  'extensions',
  'cache',
  'caches',
  'browser_sandbox',
  '.system_generated',
  'conversations',
  'telemetry',
  'history',
  'sessions',
  'backups',
  'snapshots',
  'globalstorage',
  'workspacestorage',
]);

const COMMERCIAL_OR_LIB_PATH_RE =
  /[\\/](?:program files|program files \(x86\)|windows|programdata|appdata|site-packages|dist-packages|node_modules|win-unpacked|resources[\\/]app|locales|redist|runtimes?|nvidia|intel|amd|adobe|jetbrains|tencent|kingsoft|360safe|360|wechat[\\/]\[?\d|qq[\\/]bin|chrome|firefox|edge|mingw|llvm|cuda|msvc|dotnet|python\d+|anaconda|miniconda|go[\\/]pkg|rustup|cargo[\\/]registry)[\\/]?/i;

const FULL_DISK_SKIP_DIRS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  'appdata',
  '$recycle.bin',
  'system volume information',
  'recovery',
  'perflogs',
  'msocache',
  'config.msi',
  'documents and settings',
  'windowsapps',
  'wpsystem',
  'wudownloadcache',
  'intel',
  'amd',
  'nvidia',
  'drivers',
  'swsetup',
  'dell',
  'hp',
  'lenovo',
  'steam',
  'steamlibrary',
  'epic games',
  'wegame',
  'riot games',
  'ubisoft',
  'ea games',
  'blizzard',
  'battle.net',
  'mihoyo',
  'hoyogame',
  'genshin impact',
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.venv',
  'venv',
  'virtualenv',
  'site-packages',
  'dist-packages',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.tox',
  '.cache',
  'cache',
  'cache2',
  'gpucache',
  'code cache',
  'shader cache',
  'crashdumps',
  'temp',
  'tmp',
  'logs',
  'dist',
  'build',
  'out',
  'target',
  'bin',
  'obj',
  'debug',
  'release',
  'win-unpacked',
  'packages',
  'vendor',
  '.gradle',
  '.m2',
  '.npm',
  '.pnpm-store',
  '.yarn',
  '.nuget',
  '.cargo',
  '.rustup',
  '.conda',
  'miniconda3',
  'anaconda3',
  'scoop',
  'chocolatey',
  'android',
  'flutter',
  'jdk',
  'jre',
  '.vscode',
  '.idea',
  '.vs',
  'onedrivetemp',
  '3d objects',
  'saved games',
  'searches',
  'contacts',
  'favorites',
  'links',
  'music',
  'videos',
  'ntuser.dat',
  'public',
  'default',
  'default user',
  'all users',
]);

const WORK_DOC_EXTS = new Set([
  '.docx', '.doc', '.xlsx', '.xls', '.csv', '.pptx', '.ppt', '.pdf', '.md', '.txt', '.rtf', '.xmind', '.mmap',
]);

const WORK_DESIGN_EXTS = new Set([
  '.fig', '.psd', '.ai', '.xd', '.sketch', '.blend', '.prproj', '.aep', '.c4d', '.dwg', '.dxf', '.rp',
]);

const WORK_CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.py', '.java', '.go', '.rs', '.cpp', '.c', '.cs', '.vue', '.sql', '.sh', '.ps1',
]);

const GENERIC_CONTAINER_NAMES = new Set([
  'desktop', 'documents', 'downloads', 'pictures', 'videos', 'music', 'users', 'user', 'administrator',
  'work', 'workspace', 'workspaces', 'projects', 'project', 'repos', 'repo', 'code', 'dev', 'docs', 'files', 'data',
  'scratch', 'antigravity', '.gemini', '.codex', '.claude', '.cursor', '.antigravity', '.windsurf',
  'baidunetdiskdownload', 'xunleidownload', 'quarkclouddrive', 'alidrive', 'onedrive', 'icloud', 'dropbox',
  '桌面', '文档', '下载', '工作', '项目', '资料', '文件', '新建文件夹', 'new folder', '我的文档', '百度网盘',
]);

function readTinySnippet(dirPath: string, entries: fs.Dirent[]): string {
  // Prefer README.md/txt, then package.json description — read at most 16KB to keep memory near zero
  const readme = entries.find((e) => e.isFile() && /^readme(\.md|\.txt)?$/i.test(e.name));
  if (readme) {
    try {
      const full = path.join(dirPath, readme.name);
      const st = fs.statSync(full);
      if (st.size > 0 && st.size <= 512 * 1024) {
        const fd = fs.openSync(full, 'r');
        try {
          const buf = Buffer.alloc(Math.min(st.size, 4096));
          fs.readSync(fd, buf, 0, buf.length, 0);
          if (!buf.includes(0)) {
            const lines = buf
              .toString('utf8')
              .split(/\r?\n/)
              .map((l) => l.replace(/^#+\s*/, '').trim())
              .filter((l) => l.length > 4 && !l.startsWith('![') && !l.startsWith('```') && !l.startsWith('<'));
            if (lines.length > 0) return lines.slice(0, 2).join(' — ').slice(0, 240);
          }
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {
      // ignore
    }
  }

  const pkg = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'package.json');
  if (pkg) {
    try {
      const full = path.join(dirPath, pkg.name);
      const st = fs.statSync(full);
      if (st.size > 0 && st.size <= 128 * 1024) {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as { name?: string; description?: string };
        if (parsed.description) return String(parsed.description).slice(0, 240);
      }
    } catch {
      // ignore
    }
  }

  const pyproject = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'pyproject.toml');
  if (pyproject) {
    try {
      const full = path.join(dirPath, pyproject.name);
      const raw = fs.readFileSync(full, 'utf8').slice(0, 4096);
      const m = raw.match(/description\s*=\s*["']([^"']+)["']/i);
      if (m?.[1]) return m[1].slice(0, 240);
    } catch {
      // ignore
    }
  }

  return '';
}

function yieldImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export class WorkspaceScanner {
  private watchers = new Map<number, FSWatcher>();
  private progressListeners = new Set<(ev: ScanProgressEvent) => void>();
  private scanPromise: Promise<unknown> | null = null;
  private cancelRequested = false;

  constructor(private db: DrawerDatabase) {}

  public onProgress(listener: (ev: ScanProgressEvent) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private emit(ev: ScanProgressEvent): void {
    for (const l of this.progressListeners) {
      try {
        l(ev);
      } catch {
        // Ignore listener errors
      }
    }
  }

  public cancelScan(): void {
    this.cancelRequested = true;
  }

  public listWindowsDrives(): DriveInfo[] {
    const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase();
    const drives: DriveInfo[] = [];

    for (let code = 67; code <= 90; code++) {
      // C: through Z:
      const letter = `${String.fromCharCode(code)}:`;
      const rootPath = `${letter}\\`;
      try {
        const st = fs.statfsSync(rootPath);
        const totalBytes = Number(st.blocks) * Number(st.bsize);
        const freeBytes = Number(st.bavail) * Number(st.bsize);
        if (totalBytes <= 0) continue;
        const isSystemDrive = letter === sysDrive;
        drives.push({
          letter,
          path: rootPath,
          label: isSystemDrive ? `${letter} 盘（全盘 · 含用户与 Agent 项目）` : `${letter} 盘（本地存储）`,
          totalBytes,
          freeBytes,
          isSystemDrive,
        });
      } catch {
        // Drive does not exist or is not ready
      }
    }

    return drives;
  }

  private isExcludedDirName(name: string, excludedDirs: Set<string>): boolean {
    if (!name) return false;
    const lower = name.toLowerCase();
    if (excludedDirs.has(lower)) return true;
    if (lower.startsWith('.') && lower !== '.github') return true;
    return false;
  }

  // ==================== Ultra-Low-Memory Full-PC Scan ====================

  public async fullDiskScan(drivePaths: string[]): Promise<{
    scannedDirs: number;
    scannedFiles: number;
    candidateCount: number;
    cancelled: boolean;
    footprint: StorageFootprint;
  }> {
    if (this.scanPromise) {
      await this.scanPromise;
    }

    this.cancelRequested = false;
    this.db.setScanning(true);

    const task = this.doFullDiskScan(drivePaths).finally(() => {
      this.scanPromise = null;
      this.db.setScanning(false);
    });
    this.scanPromise = task;
    return task;
  }

  private async doFullDiskScan(drivePaths: string[]): Promise<{
    scannedDirs: number;
    scannedFiles: number;
    candidateCount: number;
    cancelled: boolean;
    footprint: StorageFootprint;
  }> {
    const settings = this.db.getSettings();
    const skipDirs = new Set([
      ...FULL_DISK_SKIP_DIRS,
      ...settings.excludedDirs.map((d) => d.toLowerCase()),
    ]);
    const sysDrive = (process.env.SystemDrive || 'C:').toUpperCase();
    const userHome = path.resolve(os.homedir());

    // Scan each drive sequentially with its own fair candidate quota so E: never crowds out C: or D:!
    const normalizedDrives = drivePaths.length > 0 ? drivePaths : this.listWindowsDrives().map((d) => d.path);

    let scannedDirs = 0;
    let scannedFiles = 0;
    let indexedFiles = 0;
    let candidateCount = 0;
    let pendingWrites = 0;
    let lastEmit = 0;
    const scanEpoch = Math.floor(Date.now() / 1000);
    const MAX_CANDIDATES_PER_DRIVE = 1000;
    const MAX_TOTAL_CANDIDATES = 4000;
    const MAX_INDEXED_FULL_DISK = 20000;

    let inTx = false;
    const ensureTx = () => {
      if (!inTx) {
        this.db.beginTransaction();
        inTx = true;
      }
    };
    const flushTx = () => {
      if (inTx) {
        this.db.commitTransaction();
        inTx = false;
        pendingWrites = 0;
      }
    };

    try {
      for (const dp of normalizedDrives) {
        if (this.cancelRequested || candidateCount >= MAX_TOTAL_CANDIDATES) break;
        const driveLetter = extractDrive(dp);
        const isDriveRoot = /^[A-Za-z]:\\?$/.test(dp.trim());
        const rootPath = isDriveRoot ? `${driveLetter}\\` : path.resolve(dp);
        if (!fs.existsSync(rootPath)) continue;

        let driveCandidates = 0;
        const acceptedDirSet = new Set<string>();
        const hasAcceptedAncestor = (dirPath: string): boolean => {
          let cur = path.dirname(dirPath);
          while (cur && cur !== dirPath) {
            const norm = cur.toLowerCase();
            if (acceptedDirSet.has(norm)) return true;
            const parent = path.dirname(cur);
            if (parent === cur) break;
            cur = parent;
          }
          return false;
        };
        const stack: Array<{ dir: string; depth: number; drive: string; maxDepth: number; insideAgentDir?: boolean }> = [];

        if (isDriveRoot && driveLetter === sysDrive) {
          // Scan ENTIRE C:\ drive (all non-OS top-level folders + C:\Users\* + Agent workspaces like .gemini\antigravity\scratch)
          try {
            const topEntries = fs.readdirSync(rootPath, { withFileTypes: true });
            for (const e of topEntries) {
              if (!e.isDirectory() || e.isSymbolicLink()) continue;
              const lower = e.name.toLowerCase();
              if (lower === 'users' || skipDirs.has(lower) || lower.startsWith('$') || lower.startsWith('.')) continue;
              stack.push({ dir: path.join(rootPath, e.name), depth: 0, drive: driveLetter, maxDepth: 6 });
            }
          } catch {
            // ignore
          }

          // Scan C:\Users\* (especially Administrator and its Agent project folders!)
          const usersRoot = path.join(rootPath, 'Users');
          if (fs.existsSync(usersRoot)) {
            try {
              const userDirs = fs.readdirSync(usersRoot, { withFileTypes: true });
              for (const u of userDirs) {
                if (!u.isDirectory() || u.isSymbolicLink()) continue;
                const ul = u.name.toLowerCase();
                if (skipDirs.has(ul) || ul.startsWith('.')) continue;
                stack.push({ dir: path.join(usersRoot, u.name), depth: 0, drive: driveLetter, maxDepth: 7 });
              }
            } catch {
              if (fs.existsSync(userHome)) {
                stack.push({ dir: userHome, depth: 0, drive: driveLetter, maxDepth: 7 });
              }
            }
          }
        } else {
          stack.push({ dir: rootPath, depth: 0, drive: driveLetter, maxDepth: 6 });
        }

        while (stack.length > 0 && driveCandidates < MAX_CANDIDATES_PER_DRIVE && candidateCount < MAX_TOTAL_CANDIDATES) {
          if (this.cancelRequested) break;
          const current = stack.pop()!;
          scannedDirs++;

          if (scannedDirs % 35 === 0) {
            flushTx();
            await yieldImmediate();
          }

          if (COMMERCIAL_OR_LIB_PATH_RE.test(current.dir)) continue;
          // Strictly guarantee zero nesting: never inspect or record inside an already-accepted candidate folder
          if (hasAcceptedAncestor(current.dir)) continue;

          let entries: fs.Dirent[];
          try {
            entries = fs.readdirSync(current.dir, { withFileTypes: true });
          } catch {
            continue;
          }

          if (entries.length > 2500) continue;

          const dirName = path.basename(current.dir) || current.drive;
          const isDriveRootPath = /^[A-Za-z]:\\?$/.test(current.dir.trim()) || current.dir.length <= 3;
          const isUserHomeRoot = current.dir.toLowerCase() === userHome.toLowerCase();
          const isGeneric =
            isDriveRootPath ||
            isUserHomeRoot ||
            GENERIC_CONTAINER_NAMES.has(dirName.toLowerCase());

          const markers: string[] = [];
          const workFiles: fs.Dirent[] = [];
          const designFiles: fs.Dirent[] = [];
          const codeFiles: fs.Dirent[] = [];
          const subDirs: fs.Dirent[] = [];
          let binaryAppFiles = 0;

          for (const e of entries) {
            if (e.isSymbolicLink()) continue;
            const lower = e.name.toLowerCase();

            if (e.isDirectory()) {
              if (PROJECT_MARKER_DIRS.has(lower)) {
                markers.push(e.name);
                continue;
              }
              if (current.insideAgentDir && AGENT_INTERNAL_SKIP_DIRS.has(lower)) {
                continue;
              }
              if (lower.startsWith('.')) {
                // Allow known AI Agent workspace dot-folders (e.g. .gemini, .codex, .claude, .cursor)
                if (AGENT_DOT_DIRS_ALLOW.has(lower)) {
                  subDirs.push(e);
                }
                continue;
              }
              if (skipDirs.has(lower) || lower.startsWith('$')) continue;
              subDirs.push(e);
              continue;
            }

            if (!e.isFile()) continue;
            scannedFiles++;
            if (isSensitiveFile(e.name, settings.excludedPatterns)) continue;

            if (PROJECT_MARKER_FILES.has(lower) || lower.endsWith('.sln') || lower.endsWith('.csproj')) {
              markers.push(e.name);
            }

            const ext = path.extname(lower);
            if (ext === '.dll' || ext === '.exe' || ext === '.sys' || ext === '.pyd' || ext === '.msi') {
              binaryAppFiles++;
            } else if (WORK_DOC_EXTS.has(ext)) {
              workFiles.push(e);
            } else if (WORK_DESIGN_EXTS.has(ext)) {
              designFiles.push(e);
            } else if (WORK_CODE_EXTS.has(ext)) {
              codeFiles.push(e);
            }
          }

          // Skip installed commercial software / runtime binary directories (lots of .dll/.exe and no real source/docs)
          const looksLikeInstalledApp = binaryAppFiles >= 3 && codeFiles.length === 0 && workFiles.length <= 1;
          if (looksLikeInstalledApp) {
            continue;
          }

          const isCodeProject =
            !isGeneric &&
            markers.length > 0 &&
            (markers.includes('.git') || markers.length >= 2 || codeFiles.length >= 1 || workFiles.length >= 1);

          // If a folder has no code markers, lots of child subdirectories, and only a few loose files,
          // treat it as a category/container folder and descend into its independent project subfolders instead!
          const looksLikeCategoryContainer =
            !isCodeProject && subDirs.length >= 3 && workFiles.length <= 4 && designFiles.length === 0;

          const isDesignFolder = !isCodeProject && !isGeneric && !looksLikeCategoryContainer && designFiles.length >= 1;
          const isDocFolder =
            !isCodeProject && !isDesignFolder && !isGeneric && !looksLikeCategoryContainer && workFiles.length >= 2;

          if (isCodeProject || isDesignFolder || isDocFolder) {
            let latestMtime = 0;
            try {
              latestMtime = fs.statSync(current.dir).mtimeMs;
            } catch {
              // ignore
            }

            const allNotable = [...workFiles, ...designFiles, ...codeFiles];
            const sampleFiles: string[] = [];
            for (const nf of allNotable.slice(0, 6)) {
              sampleFiles.push(nf.name);
              try {
                const st = fs.statSync(path.join(current.dir, nf.name));
                if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
              } catch {
                // ignore
              }
            }

            const snippet = readTinySnippet(current.dir, entries);
            const kind = isCodeProject ? 'code_project' : isDesignFolder ? 'design_folder' : 'doc_folder';
            const agentTag = current.insideAgentDir ? ['Agent项目'] : [];

            ensureTx();
            this.db.upsertProjectCandidate({
              path: current.dir,
              name: dirName,
              drive: current.drive,
              kind,
              markers: [
                ...agentTag,
                ...(markers.length > 0
                  ? markers
                  : Array.from(new Set(allNotable.map((f) => path.extname(f.name).toLowerCase()).filter(Boolean)))),
              ],
              fileCount: allNotable.length + subDirs.length,
              sampleFiles,
              snippet,
              latestMtime,
            });
            acceptedDirSet.add(current.dir.toLowerCase());
            candidateCount++;
            driveCandidates++;
            pendingWrites++;

            if (indexedFiles < MAX_INDEXED_FULL_DISK) {
              this.db.upsertIndexedFile({
                path: current.dir,
                dirPath: path.dirname(current.dir),
                name: dirName,
                ext: '',
                size: 0,
                mtime: Math.floor(latestMtime || Date.now()),
                ctime: Math.floor(latestMtime || Date.now()),
                isDir: true,
                fileType: 'folder',
                contentExcerpt: snippet,
                rootId: null,
                scanEpoch,
                skipVector: true,
              });
              pendingWrites++;

              const keyFilesToIndex = [...workFiles.slice(0, 10), ...designFiles.slice(0, 6), ...codeFiles.slice(0, 5)];
              for (const kf of keyFilesToIndex) {
                if (indexedFiles >= MAX_INDEXED_FULL_DISK) break;
                const fp = path.join(current.dir, kf.name);
                try {
                  const st = fs.statSync(fp);
                  this.db.upsertIndexedFile({
                    path: fp,
                    dirPath: current.dir,
                    name: kf.name,
                    ext: path.extname(kf.name).toLowerCase(),
                    size: st.size,
                    mtime: Math.floor(st.mtimeMs),
                    ctime: Math.floor(st.birthtimeMs || st.ctimeMs),
                    isDir: false,
                    fileType: classifyFile(fp, false),
                    contentExcerpt: /^readme/i.test(kf.name) ? snippet : '',
                    rootId: null,
                    scanEpoch,
                    skipVector: true,
                  });
                  indexedFiles++;
                  pendingWrites++;
                } catch {
                  // ignore
                }
              }
            }

            if (pendingWrites >= 120) flushTx();

            // Strictly stop descending inside ANY accepted candidate folder so candidates are 100% independent & never nested!
            continue;
          } else if ((workFiles.length > 0 || designFiles.length > 0) && indexedFiles < MAX_INDEXED_FULL_DISK) {
            ensureTx();
            for (const lf of [...workFiles.slice(0, 30), ...designFiles.slice(0, 12)]) {
              if (indexedFiles >= MAX_INDEXED_FULL_DISK) break;
              const fp = path.join(current.dir, lf.name);
              try {
                const st = fs.statSync(fp);
                this.db.upsertIndexedFile({
                  path: fp,
                  dirPath: current.dir,
                  name: lf.name,
                  ext: path.extname(lf.name).toLowerCase(),
                  size: st.size,
                  mtime: Math.floor(st.mtimeMs),
                  ctime: Math.floor(st.birthtimeMs || st.ctimeMs),
                  isDir: false,
                  fileType: classifyFile(fp, false),
                  contentExcerpt: '',
                  rootId: null,
                  scanEpoch,
                  skipVector: true,
                });
                indexedFiles++;
                pendingWrites++;
              } catch {
                // ignore
              }
            }
            if (pendingWrites >= 120) flushTx();
          }

          if (current.depth < current.maxDepth) {
            for (let i = subDirs.length - 1; i >= 0; i--) {
              const subName = subDirs[i].name;
              const isAgent = current.insideAgentDir || AGENT_DOT_DIRS_ALLOW.has(subName.toLowerCase());
              stack.push({
                dir: path.join(current.dir, subName),
                depth: current.depth + 1,
                drive: current.drive,
                maxDepth: current.maxDepth,
                insideAgentDir: isAgent,
              });
            }
          }

          const now = Date.now();
          if (now - lastEmit > 180) {
            lastEmit = now;
            const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
            this.emit({
              mode: 'full_disk',
              status: 'scanning',
              scannedDirs,
              scannedFiles,
              indexedFiles,
              candidateCount,
              memoryMb: memMb,
              currentFile: current.dir,
            });
          }
        }
      }
    } finally {
      flushTx();
    }

    // A rescan must not keep old addresses of files/folders that were moved or
    // deleted. Check every indexed path + drawer link on the scanned drives and
    // drop the stale rows. Offline drives are skipped because they were not in
    // this scan.
    const scannedDriveLetters = normalizedDrives.map((d) => extractDrive(d));
    const prunedFiles = this.db.pruneMissingIndexedFiles(scannedDriveLetters);
    const prunedLinks = this.db.pruneMissingDrawerItems(scannedDriveLetters);
    const prunedCandidates = this.db.pruneMissingProjectCandidates(scannedDriveLetters);
    this.db.checkpointWal();

    const footprint = this.db.getFootprint();
    this.emit({
      mode: 'full_disk',
      status: this.cancelRequested ? 'cancelled' : 'done',
      scannedDirs,
      scannedFiles,
      indexedFiles,
      candidateCount,
      memoryMb: Math.round(footprint.memoryRssBytes / (1024 * 1024)),
      dbSizeMb: Number((footprint.dbSizeBytes / (1024 * 1024)).toFixed(2)),
      message: this.cancelRequested
        ? `已取消扫描（已发现 ${candidateCount} 个候选项目）`
        : `全盘极速扫描完成：检查 ${scannedDirs} 个目录，发现 ${candidateCount} 个候选项目；清理旧地址 ${prunedFiles} 个、失效候选 ${prunedCandidates} 个、抽屉失效关联 ${prunedLinks} 个`,
    });

    return {
      scannedDirs,
      scannedFiles,
      candidateCount,
      cancelled: this.cancelRequested,
      footprint,
    };
  }

  // ==================== Targeted Root Scan (Deep Index for Authorized Directories) ====================

  public async scanRoots(targetRootId?: number): Promise<{ scanned: number; indexed: number }> {
    if (this.scanPromise) {
      await this.scanPromise;
    }
    this.cancelRequested = false;
    const task = this.doScanRoots(targetRootId).finally(() => {
      this.scanPromise = null;
      this.db.setScanning(false);
    });
    this.scanPromise = task;
    return task;
  }

  private async doScanRoots(targetRootId?: number): Promise<{ scanned: number; indexed: number }> {
    this.db.setScanning(true);
    const settings = this.db.getSettings();
    const excludedDirs = new Set(settings.excludedDirs.map((d) => d.toLowerCase()));
    const roots = this.db
      .listRoots()
      .filter((r) => r.enabled && (targetRootId == null || r.id === targetRootId));

    let totalScanned = 0;
    let totalIndexed = 0;
    let lastEmit = 0;
    const scanEpoch = Math.floor(Date.now() / 1000);

    for (const root of roots) {
      if (this.cancelRequested) break;
      if (!fs.existsSync(root.path)) {
        this.emit({
          mode: 'root',
          rootId: root.id,
          rootPath: root.path,
          status: 'error',
          scannedFiles: totalScanned,
          indexedFiles: totalIndexed,
          message: `目录不存在或无访问权限：${root.path}`,
        });
        continue;
      }

      // Iterative DFS stack — O(depth) memory!
      const stack: Array<{ dir: string; depth: number }> = [{ dir: root.path, depth: 0 }];
      const MAX_DEPTH = 8;
      const MAX_FILES_PER_ROOT = 8000;
      let rootCount = 0;
      let dirStep = 0;

      this.emit({
        mode: 'root',
        rootId: root.id,
        rootPath: root.path,
        status: 'scanning',
        scannedFiles: totalScanned,
        indexedFiles: totalIndexed,
        currentFile: root.path,
      });

      while (stack.length > 0 && rootCount < MAX_FILES_PER_ROOT) {
        if (this.cancelRequested) break;
        const current = stack.pop()!;
        dirStep++;
        if (dirStep % 25 === 0) await yieldImmediate();

        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(current.dir, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const entry of entries) {
          if (this.cancelRequested || rootCount >= MAX_FILES_PER_ROOT) break;
          const fullPath = path.resolve(current.dir, entry.name);

          if (entry.isSymbolicLink()) continue;

          if (entry.isDirectory()) {
            if (this.isExcludedDirName(entry.name, excludedDirs)) continue;
            try {
              const st = fs.statSync(fullPath);
              const existing = this.db.getIndexedFileByPath(fullPath);
              if (existing && existing.mtime === Math.floor(st.mtimeMs)) {
                this.db.touchFileEpoch(fullPath, scanEpoch);
              } else {
                this.db.upsertIndexedFile({
                  path: fullPath,
                  dirPath: current.dir,
                  name: entry.name,
                  ext: '',
                  size: 0,
                  mtime: Math.floor(st.mtimeMs),
                  ctime: Math.floor(st.birthtimeMs || st.ctimeMs),
                  isDir: true,
                  fileType: 'folder',
                  contentExcerpt: '',
                  rootId: root.id,
                  scanEpoch,
                  skipVector: true,
                });
              }
            } catch {
              // skip unreadable dir
            }

            if (current.depth < MAX_DEPTH) {
              stack.push({ dir: fullPath, depth: current.depth + 1 });
            }
            continue;
          }

          if (!entry.isFile()) continue;
          if (isSensitiveFile(entry.name, settings.excludedPatterns)) continue;

          totalScanned++;
          rootCount++;

          const indexed = await this.indexSingleFile(
            fullPath,
            root.id,
            settings.maxFileSizeMb,
            settings.excludedPatterns,
            scanEpoch
          );
          if (indexed) totalIndexed++;

          const now = Date.now();
          if (now - lastEmit > 180) {
            lastEmit = now;
            this.emit({
              mode: 'root',
              rootId: root.id,
              rootPath: root.path,
              status: 'extracting',
              scannedFiles: totalScanned,
              indexedFiles: totalIndexed,
              memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
              currentFile: fullPath,
            });
          }
        }
      }

      if (!this.cancelRequested) {
        this.db.markStaleRootFilesByEpoch(root.id, scanEpoch);
      }
      this.db.updateRootScanMeta(root.id);
    }

    this.db.checkpointWal();

    this.emit({
      mode: 'root',
      status: this.cancelRequested ? 'cancelled' : 'done',
      scannedFiles: totalScanned,
      indexedFiles: totalIndexed,
      message: `扫描完成：共检查 ${totalScanned} 个文件，更新 ${totalIndexed} 项索引`,
    });

    return { scanned: totalScanned, indexed: totalIndexed };
  }

  public async indexSingleFile(
    fullPath: string,
    rootId: number | null,
    maxFileSizeMb: number,
    excludedPatterns: string[],
    scanEpoch = Math.floor(Date.now() / 1000)
  ): Promise<boolean> {
    const normalized = path.resolve(fullPath);
    const name = path.basename(normalized);
    if (isSensitiveFile(name, excludedPatterns)) return false;

    let st: fs.Stats;
    try {
      st = fs.statSync(normalized);
      if (!st.isFile()) return false;
    } catch {
      return false;
    }

    const mtime = Math.floor(st.mtimeMs);
    const ctime = Math.floor(st.birthtimeMs || st.ctimeMs);
    const existing = this.db.getIndexedFileByPath(normalized);
    if (existing && existing.existsFlag && existing.mtime === mtime && existing.size === st.size) {
      this.db.touchFileEpoch(normalized, scanEpoch);
      return false;
    }

    const ext = path.extname(name).toLowerCase();
    const fileType = classifyFile(normalized, false);
    // Keep extracted excerpt compact (max 2400 chars) to save storage & memory
    const excerpt = await extractFileText(normalized, {
      maxChars: 2400,
      maxFileSizeMb,
      extraSensitivePatterns: excludedPatterns,
    });

    this.db.upsertIndexedFile({
      path: normalized,
      dirPath: path.dirname(normalized),
      name,
      ext,
      size: st.size,
      mtime,
      ctime,
      isDir: false,
      fileType,
      contentExcerpt: excerpt,
      rootId,
      scanEpoch,
      skipVector: !excerpt && fileType === 'other',
    });

    return true;
  }

  public syncWatchers(): void {
    const settings = this.db.getSettings();
    if (!settings.autoWatch) {
      this.stopAllWatchers();
      return;
    }

    const roots = this.db.listRoots();
    const activeIds = new Set<number>();

    for (const root of roots) {
      if (!root.enabled || !fs.existsSync(root.path)) continue;
      activeIds.add(root.id);
      if (this.watchers.has(root.id)) continue;

      const excludedDirs = new Set(settings.excludedDirs.map((d) => d.toLowerCase()));
      const watcher = chokidar.watch(root.path, {
        ignoreInitial: true,
        persistent: true,
        depth: 6,
        awaitWriteFinish: {
          stabilityThreshold: 700,
          pollInterval: 150,
        },
        ignored: (targetPath: string) => {
          const parts = targetPath.split(/[\\/]/);
          for (const part of parts) {
            if (excludedDirs.has(part.toLowerCase())) return true;
          }
          const base = path.basename(targetPath);
          if (isSensitiveFile(base, settings.excludedPatterns)) return true;
          return false;
        },
      });

      const handleUpsert = async (filePath: string) => {
        try {
          const curSettings = this.db.getSettings();
          await this.indexSingleFile(
            filePath,
            root.id,
            curSettings.maxFileSizeMb,
            curSettings.excludedPatterns
          );
          this.db.updateRootScanMeta(root.id);
        } catch {
          // Ignore transient watcher errors
        }
      };

      watcher
        .on('add', handleUpsert)
        .on('change', handleUpsert)
        .on('unlink', (filePath: string) => {
          this.db.markFileDeleted(filePath);
          this.db.updateRootScanMeta(root.id);
        })
        .on('error', () => {
          // Keep app stable on Windows permission errors
        });

      this.watchers.set(root.id, watcher);
    }

    for (const [id, watcher] of this.watchers.entries()) {
      if (!activeIds.has(id)) {
        void watcher.close();
        this.watchers.delete(id);
      }
    }
  }

  public stopAllWatchers(): void {
    for (const watcher of this.watchers.values()) {
      void watcher.close();
    }
    this.watchers.clear();
  }
}
