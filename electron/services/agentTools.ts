import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AppSettings } from '../../shared/types';
import { extractFileText, isSensitiveFile, redactSecrets } from './extractor';

const execFileAsync = promisify(execFile);

const READONLY_CMD_ALLOW_PREFIX =
  /^(dir|ls|gci|get-childitem|get-item|get-itemproperty|get-content|gc|cat|type|where|where\.exe|git\s+(status|log|branch|remote|diff|show|tag)|tree|findstr|select-string|get-volume|get-psdrive|get-date|pwd|get-location|hostname|whoami|test-path|measure-object|node\s+-v|python\s+--version|npm\s+-v)\b/i;

const READONLY_PIPE_STAGE_PREFIX =
  /^(select-object|select|where-object|where|\?|sort-object|sort|measure-object|measure|group-object|group|format-table|ft|format-list|fl|out-string|findstr|select-string|convertto-json|convertto-csv|foreach-object|%)\b/i;

const DANGEROUS_CMD_TOKENS =
  /(?:;|&&|\|\||>|>>|\b(?:rm|del|erase|rd|rmdir|remove-item|move-item|rename-item|set-content|add-content|out-file|new-item|copy-item|clear-content|set-itemproperty|remove-itemproperty|format|shutdown|restart-computer|stop-process|kill|reg\s+add|reg\s+delete|sc\s+|net\s+user|icacls|takeown|start-process|invoke-expression|invoke-webrequest|invoke-restmethod|iex|iwr|irm|curl|wget|npm\s+install|pip\s+install)\b)/i;

const SEARCH_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  'out',
  'release',
  '.next',
  '.nuxt',
  '.vite',
  '.cache',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'bin',
  'obj',
  '.idea',
  '$recycle.bin',
  'system volume information',
]);

const OFFICE_OR_PDF_EXTS = new Set(['.docx', '.xlsx', '.xls', '.pptx', '.pdf']);

export function isStrictlyReadOnlyCommand(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (!trimmed || trimmed.length > 800) return false;
  if (DANGEROUS_CMD_TOKENS.test(trimmed)) return false;

  const segments = trimmed
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return false;
  if (!READONLY_CMD_ALLOW_PREFIX.test(segments[0])) return false;

  for (let i = 1; i < segments.length; i++) {
    if (!READONLY_PIPE_STAGE_PREFIX.test(segments[i])) return false;
  }
  return true;
}

export function getCommandAllowScope(command: string): { scope: string; label: string } {
  const firstToken = command
    .trim()
    .split(/\s+/)[0]
    ?.replace(/^['"]|['"]$/g, '')
    .toLowerCase();
  if (!firstToken) return { scope: 'tool:run_command', label: '本会话始终允许执行命令' };
  return {
    scope: `cmd:${firstToken}`,
    label: `本会话始终允许 ${firstToken} 类命令`,
  };
}

export async function runPowerShellUtf8(
  command: string,
  cwd?: string,
  timeoutMs = 25000
): Promise<{ ok: boolean; output: string }> {
  const wrapped = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ${command}`;
  try {
    const { stdout, stderr } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', wrapped],
      {
        cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      }
    );
    const out = [stdout?.trim(), stderr?.trim() ? `[stderr]\n${stderr.trim()}` : '']
      .filter(Boolean)
      .join('\n');
    return { ok: true, output: out.slice(0, 10000) || '（命令执行完成，无输出）' };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const out = [e.stdout?.trim(), e.stderr?.trim(), e.message].filter(Boolean).join('\n');
    return { ok: false, output: out.slice(0, 6000) || String(err) };
  }
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replace(/\*\*/g, '___DOUBLE_STAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/___DOUBLE_STAR___/g, '.*');
  return new RegExp(`^${escaped}$`, 'i');
}

export function globFiles(
  baseDir: string,
  pattern: string,
  limit = 80
): { ok: boolean; matches: string[]; scannedDirs: number; error?: string } {
  const resolved = path.resolve(baseDir);
  if (!fs.existsSync(resolved)) {
    return { ok: false, matches: [], scannedDirs: 0, error: `目录不存在：${resolved}` };
  }
  const cleanPat = (pattern || '*').trim().replace(/\\/g, '/');
  const matchBasenameOnly = !cleanPat.includes('/');
  const regex = globToRegExp(cleanPat);
  const matches: string[] = [];
  let scannedDirs = 0;
  const maxDirs = 4000;
  const cap = Math.min(Math.max(limit, 1), 200);

  const stack: Array<{ dir: string; depth: number }> = [{ dir: resolved, depth: 0 }];
  while (stack.length > 0 && matches.length < cap && scannedDirs < maxDirs) {
    const cur = stack.pop()!;
    scannedDirs++;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(cur.dir, e.name);
      if (e.isDirectory()) {
        if (SEARCH_SKIP_DIRS.has(e.name.toLowerCase())) continue;
        if (cur.depth < 8) stack.push({ dir: full, depth: cur.depth + 1 });
        continue;
      }
      if (!e.isFile()) continue;
      const rel = path.relative(resolved, full).replace(/\\/g, '/');
      if (matchBasenameOnly ? regex.test(e.name) : regex.test(rel)) {
        matches.push(full);
        if (matches.length >= cap) break;
      }
    }
  }

  return { ok: true, matches, scannedDirs };
}

export function grepSearch(
  baseDir: string,
  query: string,
  opts?: { isRegex?: boolean; filePattern?: string; limit?: number; excludedPatterns?: string[] }
): {
  ok: boolean;
  hits: Array<{ file: string; line: number; text: string }>;
  scannedFiles: number;
  error?: string;
} {
  const resolved = path.resolve(baseDir);
  if (!fs.existsSync(resolved)) {
    return { ok: false, hits: [], scannedFiles: 0, error: `路径不存在：${resolved}` };
  }
  if (!query.trim()) {
    return { ok: false, hits: [], scannedFiles: 0, error: '搜索词不能为空' };
  }

  let matcher: RegExp;
  try {
    matcher = opts?.isRegex
      ? new RegExp(query, 'i')
      : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  } catch (err) {
    return { ok: false, hits: [], scannedFiles: 0, error: `无效正则表达式：${String(err)}` };
  }

  const fileRegex = opts?.filePattern ? globToRegExp(opts.filePattern.trim()) : null;
  const cap = Math.min(Math.max(opts?.limit ?? 50, 1), 150);
  const hits: Array<{ file: string; line: number; text: string }> = [];
  let scannedFiles = 0;
  const maxFiles = 2500;

  const inspectFile = (fp: string) => {
    const name = path.basename(fp);
    if (isSensitiveFile(name, opts?.excludedPatterns ?? [])) return;
    if (fileRegex && !fileRegex.test(name)) return;
    let st: fs.Stats;
    try {
      st = fs.statSync(fp);
      if (!st.isFile() || st.size === 0 || st.size > 1.5 * 1024 * 1024) return;
    } catch {
      return;
    }
    scannedFiles++;
    try {
      const buf = fs.readFileSync(fp);
      // Skip binary files
      if (buf.subarray(0, 1024).includes(0)) return;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (matcher.test(lines[i])) {
          hits.push({
            file: fp,
            line: i + 1,
            text: redactSecrets(lines[i].trim()).slice(0, 240),
          });
          if (hits.length >= cap) return;
        }
      }
    } catch {
      // ignore unreadable files
    }
  };

  try {
    const rootStat = fs.statSync(resolved);
    if (rootStat.isFile()) {
      inspectFile(resolved);
      return { ok: true, hits, scannedFiles };
    }
  } catch (err) {
    return { ok: false, hits: [], scannedFiles: 0, error: String(err) };
  }

  const stack: Array<{ dir: string; depth: number }> = [{ dir: resolved, depth: 0 }];
  while (stack.length > 0 && hits.length < cap && scannedFiles < maxFiles) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue;
      const full = path.join(cur.dir, e.name);
      if (e.isDirectory()) {
        if (SEARCH_SKIP_DIRS.has(e.name.toLowerCase())) continue;
        if (cur.depth < 7) stack.push({ dir: full, depth: cur.depth + 1 });
        continue;
      }
      if (!e.isFile()) continue;
      inspectFile(full);
      if (hits.length >= cap || scannedFiles >= maxFiles) break;
    }
  }

  return { ok: true, hits, scannedFiles };
}

export async function readFileWithLines(
  filePath: string,
  settings: AppSettings,
  startLine?: number,
  endLine?: number
): Promise<{ ok: boolean; output: string; totalLines?: number; summary: string }> {
  const resolved = path.resolve(filePath);
  if (settings.privacyMode === 'metadata_only') {
    return {
      ok: false,
      summary: '隐私模式阻止读取正文',
      output: '{"blocked":true,"reason":"当前为仅元数据隐私模式"}',
    };
  }
  if (isSensitiveFile(path.basename(resolved), settings.excludedPatterns)) {
    return {
      ok: false,
      summary: '敏感密钥文件已拦截',
      output: '{"blocked":true,"reason":"匹配密钥/敏感文件保护规则"}',
    };
  }
  if (!fs.existsSync(resolved)) {
    return { ok: false, summary: '文件不存在', output: '{"error":"file not found"}' };
  }

  const ext = path.extname(resolved).toLowerCase();
  if (OFFICE_OR_PDF_EXTS.has(ext)) {
    const raw = await extractFileText(resolved, {
      maxChars: 18000,
      maxFileSizeMb: settings.maxFileSizeMb,
      extraSensitivePatterns: settings.excludedPatterns,
    });
    const safe = redactSecrets(raw || '（无可读文本内容）');
    return {
      ok: true,
      summary: `已解析 ${path.basename(resolved)}（${safe.length} 字）`,
      output: safe,
    };
  }

  try {
    const st = fs.statSync(resolved);
    if (st.isDirectory()) {
      return { ok: false, summary: '目标是目录，请改用 inspect_directory', output: '{"error":"path is a directory"}' };
    }
    if (st.size > settings.maxFileSizeMb * 1024 * 1024) {
      return { ok: false, summary: '文件超过大小上限', output: `{"error":"file exceeds ${settings.maxFileSizeMb}MB"}` };
    }
    const buf = fs.readFileSync(resolved);
    if (buf.subarray(0, 1024).includes(0)) {
      return { ok: false, summary: '二进制文件无法直接阅读', output: '{"error":"binary file"}' };
    }
    const allLines = buf.toString('utf8').split(/\r?\n/);
    const total = allLines.length;
    const from = Math.max(1, Number(startLine || 1));
    const to = Math.min(total, Number(endLine || from + 249));
    const numbered = allLines
      .slice(from - 1, to)
      .map((line, idx) => `${from + idx}: ${line}`)
      .join('\n');
    const safe = redactSecrets(numbered).slice(0, 20000);
    const rangeNote = `显示第 ${from}-${to} 行（共 ${total} 行）`;
    return {
      ok: true,
      totalLines: total,
      summary: `已读取 ${path.basename(resolved)} · ${rangeNote}`,
      output: `[${resolved} | ${rangeNote}]\n${safe}`,
    };
  } catch (err) {
    return { ok: false, summary: '读取文件失败', output: JSON.stringify({ error: String(err) }) };
  }
}

export function buildUnifiedDiffSnippet(
  filePath: string,
  oldBlock: string,
  newBlock: string
): string {
  const oldLines = oldBlock.split(/\r?\n/).slice(0, 60);
  const newLines = newBlock.split(/\r?\n/).slice(0, 60);
  const lines: string[] = [`--- a/${path.basename(filePath)}`, `+++ b/${path.basename(filePath)}`];
  for (const l of oldLines) lines.push(`- ${l}`);
  for (const l of newLines) lines.push(`+ ${l}`);
  if (oldBlock.split(/\r?\n/).length > 60 || newBlock.split(/\r?\n/).length > 60) {
    lines.push('... (差异较长，已折叠剩余行)');
  }
  return lines.join('\n');
}

export function validateAndPreviewEdit(
  filePath: string,
  oldString: string,
  newString: string
): { ok: boolean; diff?: string; error?: string; occurrences?: number } {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) return { ok: false, error: `文件不存在：${resolved}` };
  if (!oldString) return { ok: false, error: 'old_string 不能为空' };
  try {
    const content = fs.readFileSync(resolved, 'utf8');
    const count = content.split(oldString).length - 1;
    if (count === 0) {
      return {
        ok: false,
        error: '未在文件中找到完全匹配的 old_string（请先用 read_file 核对精确缩进和换行）',
      };
    }
    return {
      ok: true,
      occurrences: count,
      diff: buildUnifiedDiffSnippet(resolved, oldString, newString),
    };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export function applySurgicalEdit(
  filePath: string,
  oldString: string,
  newString: string,
  replaceAll = false
): { ok: boolean; output: string; diff?: string } {
  const resolved = path.resolve(filePath);
  const check = validateAndPreviewEdit(resolved, oldString, newString);
  if (!check.ok) return { ok: false, output: check.error || '编辑校验失败' };
  try {
    const content = fs.readFileSync(resolved, 'utf8');
    const updated = replaceAll
      ? content.split(oldString).join(newString)
      : content.replace(oldString, newString);
    fs.writeFileSync(resolved, updated, 'utf8');
    const replacedCount = replaceAll ? check.occurrences ?? 1 : 1;
    return {
      ok: true,
      diff: check.diff,
      output: `已精准修改 ${resolved}（替换 ${replacedCount} 处）`,
    };
  } catch (err) {
    return { ok: false, output: `写入失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

// ==================== Web Search & URL Fetch ====================

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export async function webSearch(
  query: string,
  limit = 6
): Promise<{
  ok: boolean;
  results: Array<{ title: string; url: string; snippet: string }>;
  engine: string;
  error?: string;
}> {
  const q = query.trim();
  if (!q) return { ok: false, results: [], engine: 'none', error: '搜索词不能为空' };
  const cap = Math.min(Math.max(limit, 1), 10);
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };

  // Engine 1: Bing HTML (works reliably in CN and globally!)
  try {
    const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(q)}&count=${cap + 2}`, {
      headers,
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const html = await res.text();
      const results: Array<{ title: string; url: string; snippet: string }> = [];
      const blockRe = /<li class="b_algo"[\s\S]*?<\/li>/gi;
      let m: RegExpExecArray | null;
      while ((m = blockRe.exec(html)) !== null && results.length < cap) {
        const block = m[0];
        const linkMatch = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
        if (!linkMatch) continue;
        const url = linkMatch[1].replace(/&amp;/g, '&');
        const title = stripHtmlToText(linkMatch[2]);
        const snipMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        const snippet = snipMatch ? stripHtmlToText(snipMatch[1]).slice(0, 260) : '';
        if (title && url) results.push({ title, url, snippet });
      }
      if (results.length > 0) {
        return { ok: true, results, engine: 'bing' };
      }
    }
  } catch {
    // fallback to DuckDuckGo
  }

  // Engine 2: DuckDuckGo HTML fallback
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
      headers,
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const html = await res.text();
      const results: Array<{ title: string; url: string; snippet: string }> = [];
      const resRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/gi;
      let m: RegExpExecArray | null;
      while ((m = resRe.exec(html)) !== null && results.length < cap) {
        let url = m[1];
        const uddg = url.match(/uddg=([^&]+)/);
        if (uddg) url = decodeURIComponent(uddg[1]);
        const title = stripHtmlToText(m[2]);
        const snippet = m[3] ? stripHtmlToText(m[3]).slice(0, 260) : '';
        if (title && url.startsWith('http')) results.push({ title, url, snippet });
      }
      if (results.length > 0) {
        return { ok: true, results, engine: 'duckduckgo' };
      }
    }
  } catch (err) {
    return { ok: false, results: [], engine: 'duckduckgo', error: `联网搜索失败：${String(err)}` };
  }

  return { ok: false, results: [], engine: 'none', error: '未能从搜索引擎获取到有效结果（可能网络受限）' };
}

export async function fetchUrlText(
  rawUrl: string,
  maxChars = 14000
): Promise<{ ok: boolean; title?: string; content: string; error?: string }> {
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, content: '', error: 'URL 必须以 http:// 或 https:// 开头' };
  }
  try {
    const res = await fetch(trimmed, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/json,text/plain,*/*',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      return { ok: false, content: '', error: `HTTP ${res.status}` };
    }
    const ctype = res.headers.get('content-type') || '';
    const body = await res.text();
    if (ctype.includes('application/json') || ctype.includes('text/plain')) {
      return { ok: true, content: body.slice(0, maxChars) };
    }
    const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripHtmlToText(titleMatch[1]).slice(0, 140) : undefined;
    const text = stripHtmlToText(body).slice(0, maxChars);
    return { ok: true, title, content: text || '（网页正文为空）' };
  } catch (err) {
    return { ok: false, content: '', error: `抓取网页失败：${err instanceof Error ? err.message : String(err)}` };
  }
}
