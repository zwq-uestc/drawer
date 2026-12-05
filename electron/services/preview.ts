import fs from 'node:fs';
import path from 'node:path';
import type { FilePreviewData } from '../../shared/types';
import { classifyFile, extractFileText, isSensitiveFile } from './extractor';

export function buildFilePreviewUrl(filePath: string): string {
  return `drawer-file://local?path=${encodeURIComponent(path.resolve(filePath))}`;
}

export async function getFilePreview(
  targetPath: string,
  extraSensitivePatterns: string[] = []
): Promise<FilePreviewData> {
  const normalized = path.resolve(targetPath);
  const name = path.basename(normalized) || normalized;

  if (!fs.existsSync(normalized)) {
    return {
      path: normalized,
      name,
      ext: path.extname(name).toLowerCase(),
      fileType: 'other',
      size: 0,
      mtime: 0,
      exists: false,
      previewKind: 'unsupported',
      error: '该文件或目录当前不存在，可能已被移动、重命名或位于离线磁盘中。',
    };
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(normalized);
  } catch (err) {
    return {
      path: normalized,
      name,
      ext: path.extname(name).toLowerCase(),
      fileType: 'other',
      size: 0,
      mtime: 0,
      exists: false,
      previewKind: 'unsupported',
      error: `无法读取文件属性：${String(err)}`,
    };
  }

  if (st.isDirectory()) {
    try {
      const entries = fs
        .readdirSync(normalized, { withFileTypes: true })
        .slice(0, 150)
        .map((e) => {
          const p = path.join(normalized, e.name);
          let size = 0;
          let mtime = 0;
          try {
            const est = fs.statSync(p);
            size = e.isDirectory() ? 0 : est.size;
            mtime = est.mtimeMs;
          } catch {
            // ignore
          }
          return {
            name: e.name,
            path: p,
            isDir: e.isDirectory(),
            size,
            mtime,
          };
        })
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));

      return {
        path: normalized,
        name,
        ext: '',
        fileType: 'folder',
        size: 0,
        mtime: st.mtimeMs,
        exists: true,
        previewKind: 'directory',
        dirEntries: entries,
      };
    } catch (err) {
      return {
        path: normalized,
        name,
        ext: '',
        fileType: 'folder',
        size: 0,
        mtime: st.mtimeMs,
        exists: true,
        previewKind: 'unsupported',
        error: `无法读取目录内容：${String(err)}`,
      };
    }
  }

  const ext = path.extname(name).toLowerCase();
  const fileType = classifyFile(normalized, false);

  if (isSensitiveFile(name, extraSensitivePatterns)) {
    return {
      path: normalized,
      name,
      ext,
      fileType,
      size: st.size,
      mtime: st.mtimeMs,
      exists: true,
      previewKind: 'unsupported',
      error: '该文件匹配敏感/密钥文件保护规则，已禁止自动预览与索引。',
    };
  }

  if (fileType === 'image') {
    return {
      path: normalized,
      name,
      ext,
      fileType,
      size: st.size,
      mtime: st.mtimeMs,
      exists: true,
      previewKind: 'image',
      mediaUrl: buildFilePreviewUrl(normalized),
    };
  }

  if (fileType === 'pdf') {
    const textContent = await extractFileText(normalized, { maxChars: 16000, maxFileSizeMb: 40 });
    return {
      path: normalized,
      name,
      ext,
      fileType,
      size: st.size,
      mtime: st.mtimeMs,
      exists: true,
      previewKind: 'pdf',
      mediaUrl: buildFilePreviewUrl(normalized),
      textContent,
    };
  }

  if (
    fileType === 'code' ||
    fileType === 'document' ||
    fileType === 'spreadsheet' ||
    fileType === 'presentation'
  ) {
    const textContent = await extractFileText(normalized, {
      maxChars: 30000,
      maxFileSizeMb: 30,
      extraSensitivePatterns,
    });
    if (textContent) {
      return {
        path: normalized,
        name,
        ext,
        fileType,
        size: st.size,
        mtime: st.mtimeMs,
        exists: true,
        previewKind: 'text',
        textContent,
        truncated: textContent.length >= 29900,
      };
    }
  }

  return {
    path: normalized,
    name,
    ext,
    fileType,
    size: st.size,
    mtime: st.mtimeMs,
    exists: true,
    previewKind: 'unsupported',
    error: `暂不支持内置预览 ${ext || '此类'} 文件，可点击上方按钮使用系统默认程序打开。`,
  };
}
