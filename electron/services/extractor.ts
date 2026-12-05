import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type { FileCategory } from '../../shared/types';

const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.java', '.kt', '.go',
  '.rs', '.c', '.cpp', '.h', '.hpp', '.cs', '.php', '.rb', '.swift', '.vue',
  '.svelte', '.html', '.htm', '.css', '.scss', '.less', '.sql', '.sh', '.ps1',
  '.bat', '.cmd', '.json', '.yaml', '.yml', '.toml', '.ini', '.xml', '.gradle',
]);

const TEXT_DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.rst', '.rtf', '.log', '.tex']);
const WORD_EXTS = new Set(['.docx']);
const SHEET_EXTS = new Set(['.xlsx', '.xls', '.csv']);
const PPT_EXTS = new Set(['.pptx']);
const PDF_EXTS = new Set(['.pdf']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico']);
const DESIGN_EXTS = new Set(['.fig', '.psd', '.ai', '.xd', '.sketch', '.blend', '.prproj', '.aep', '.c4d']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.wmv']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.ogg', '.aac']);
const ARCHIVE_EXTS = new Set(['.zip', '.rar', '.7z', '.tar', '.gz']);

export const DEFAULT_EXCLUDED_DIRS = [
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  'out',
  'target',
  '.idea',
  '.vscode',
  '$RECYCLE.BIN',
  'System Volume Information',
  'Windows',
  'Program Files',
  'Program Files (x86)',
  'ProgramData',
  'AppData',
];

export const DEFAULT_SENSITIVE_PATTERNS = [
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.kdbx',
  'id_rsa',
  'id_rsa.*',
  'id_ed25519',
  'id_ed25519.*',
  '*secret*',
  '*credential*',
  '*.sqlite-wal',
  '*.sqlite-shm',
];

export function classifyFile(filePath: string, isDir: boolean): FileCategory {
  if (isDir) return 'folder';
  const ext = path.extname(filePath).toLowerCase();
  if (CODE_EXTS.has(ext)) return 'code';
  if (TEXT_DOC_EXTS.has(ext) || WORD_EXTS.has(ext) || ext === '.doc') return 'document';
  if (SHEET_EXTS.has(ext)) return 'spreadsheet';
  if (PPT_EXTS.has(ext) || ext === '.ppt') return 'presentation';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (DESIGN_EXTS.has(ext)) return 'design';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  return 'other';
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

export function isSensitiveFile(fileName: string, extraPatterns: string[] = []): boolean {
  const patterns = [...DEFAULT_SENSITIVE_PATTERNS, ...extraPatterns];
  const lower = fileName.toLowerCase();
  for (const pat of patterns) {
    if (!pat.trim()) continue;
    if (globToRegex(pat.trim()).test(lower)) return true;
  }
  return false;
}

export function redactSecrets(text: string): string {
  return text
    .replace(/(sk-[a-zA-Z0-9_-]{16,})/g, '[REDACTED_KEY]')
    .replace(/(AIza[0-9A-Za-z_-]{25,})/g, '[REDACTED_KEY]')
    .replace(/(ghp_[0-9A-Za-z]{25,})/g, '[REDACTED_TOKEN]')
    .replace(/((?:api[_-]?key|password|secret|token)\s*[:=]\s*["']?)[^\s"']{8,}/gi, '$1[REDACTED]');
}

function normalizeWhitespace(raw: string, maxChars: number): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, maxChars);
}

function extractPptxText(filePath: string, maxChars: number): string {
  const zip = new AdmZip(filePath);
  const slideEntries = zip
    .getEntries()
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/i.test(e.entryName))
    .sort((a, b) => {
      const na = Number(a.entryName.match(/\d+/)?.[0] ?? 0);
      const nb = Number(b.entryName.match(/\d+/)?.[0] ?? 0);
      return na - nb;
    });

  const chunks: string[] = [];
  for (const entry of slideEntries) {
    const xml = entry.getData().toString('utf8');
    const texts: string[] = [];
    const regex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(xml)) !== null) {
      const decoded = m[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      if (decoded.trim()) texts.push(decoded.trim());
    }
    if (texts.length > 0) {
      chunks.push(texts.join(' '));
    }
    if (chunks.join('\n').length >= maxChars) break;
  }
  return normalizeWhitespace(chunks.join('\n'), maxChars);
}

async function extractPdfText(filePath: string, maxChars: number): Promise<string> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(fs.readFileSync(filePath));
    const loadingTask = pdfjs.getDocument({
      data,
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
    });
    const doc = await loadingTask.promise;
    const maxPages = Math.min(doc.numPages, 25);
    const parts: string[] = [];
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ');
      if (pageText.trim()) parts.push(pageText.trim());
      if (parts.join('\n').length >= maxChars) break;
    }
    await doc.destroy();
    return normalizeWhitespace(parts.join('\n'), maxChars);
  } catch {
    return '';
  }
}

export async function extractFileText(
  filePath: string,
  options?: { maxChars?: number; maxFileSizeMb?: number; extraSensitivePatterns?: string[] }
): Promise<string> {
  const maxChars = options?.maxChars ?? 12000;
  const maxBytes = (options?.maxFileSizeMb ?? 25) * 1024 * 1024;
  const fileName = path.basename(filePath);

  if (isSensitiveFile(fileName, options?.extraSensitivePatterns)) {
    return '';
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) return '';
  } catch {
    return '';
  }

  const ext = path.extname(filePath).toLowerCase();

  try {
    if (CODE_EXTS.has(ext) || TEXT_DOC_EXTS.has(ext)) {
      const fd = fs.openSync(filePath, 'r');
      try {
        const readSize = Math.min(stat.size, 65536);
        const buf = Buffer.alloc(readSize);
        fs.readSync(fd, buf, 0, readSize, 0);
        // Reject binary files containing null bytes
        if (buf.includes(0)) return '';
        return normalizeWhitespace(buf.toString('utf8'), maxChars);
      } finally {
        fs.closeSync(fd);
      }
    }

    if (WORD_EXTS.has(ext)) {
      const res = await mammoth.extractRawText({ path: filePath });
      return normalizeWhitespace(res.value ?? '', maxChars);
    }

    if (SHEET_EXTS.has(ext)) {
      if (ext === '.csv') {
        const raw = fs.readFileSync(filePath, 'utf8');
        return normalizeWhitespace(raw, maxChars);
      }
      const wb = XLSX.readFile(filePath, { sheetRows: 120 });
      const parts: string[] = [];
      for (const name of wb.SheetNames.slice(0, 8)) {
        const sheet = wb.Sheets[name];
        const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
        if (csv.trim()) parts.push(`[${name}]\n${csv}`);
        if (parts.join('\n').length >= maxChars) break;
      }
      return normalizeWhitespace(parts.join('\n'), maxChars);
    }

    if (PPT_EXTS.has(ext)) {
      return extractPptxText(filePath, maxChars);
    }

    if (PDF_EXTS.has(ext)) {
      return await extractPdfText(filePath, maxChars);
    }
  } catch {
    return '';
  }

  return '';
}
