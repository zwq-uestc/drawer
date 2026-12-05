import React, { useEffect, useState } from 'react';
import {
  Copy,
  ExternalLink,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Terminal,
  X,
} from 'lucide-react';
import type { FileCategory, FilePreviewData } from '@shared/types';

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function FileTypeIcon({ type, className = 'w-4 h-4' }: { type: FileCategory; className?: string }) {
  switch (type) {
    case 'folder':
      return <Folder className={`${className} text-warn`} />;
    case 'code':
      return <FileCode2 className={`${className} text-info`} />;
    case 'spreadsheet':
      return <FileSpreadsheet className={`${className} text-positive`} />;
    case 'image':
    case 'design':
      return <FileImage className={`${className} text-accent`} />;
    default:
      return <FileText className={`${className} text-ink-4`} />;
  }
}

interface Props {
  filePath: string | null;
  onClose: () => void;
  onNotify: (msg: string) => void;
  onSelectPath?: (p: string) => void;
}

export const FilePreviewModal: React.FC<Props> = ({ filePath, onClose, onNotify, onSelectPath }) => {
  const [data, setData] = useState<FilePreviewData | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!filePath) return;
    let active = true;
    setLoading(true);
    window.drawerApi
      .previewFile(filePath)
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filePath]);

  if (!filePath) return null;

  const handleOpen = async () => {
    const res = await window.drawerApi.openFile(filePath);
    if (!res.ok) onNotify(res.error || '打开失败');
  };

  const handleLocate = async () => {
    const res = await window.drawerApi.showInFolder(filePath);
    if (!res.ok) onNotify(res.error || '定位失败');
  };

  const handleTerminal = async () => {
    const res = await window.drawerApi.openTerminalInFolder(filePath);
    if (!res.ok) onNotify(res.error || '打开终端失败');
  };

  const handleCopy = async () => {
    await window.drawerApi.copyPath(filePath);
    onNotify('已复制完整路径');
  };

  return (
    <div
      className="scrim z-50 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="modal flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hairline-b flex items-center gap-3 bg-surface-2 px-5 py-3.5">
          <FileTypeIcon type={data?.fileType ?? 'other'} className="h-5 w-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold text-ink-1">
              {data?.name ?? filePath}
            </div>
            <div className="truncate font-mono text-[11.5px] text-ink-3">{filePath}</div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={handleOpen}
              className="btn btn-sm btn-secondary"
              title="使用默认程序打开"
            >
              <ExternalLink /> 打开
            </button>
            <button
              onClick={handleLocate}
              className="btn btn-sm btn-secondary"
              title="在资源管理器中定位"
            >
              <FolderOpen /> 定位目录
            </button>
            <button
              onClick={handleTerminal}
              className="btn btn-sm btn-secondary"
              title="在此目录打开 PowerShell"
            >
              <Terminal /> 终端
            </button>
            <button
              onClick={handleCopy}
              className="btn btn-sm btn-secondary"
              title="复制完整路径"
            >
              <Copy /> 复制路径
            </button>
            <button
              onClick={onClose}
              className="btn btn-icon btn-sm btn-ghost"
              aria-label="关闭预览"
            >
              <X />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-canvas p-5">
          {loading ? (
            <div className="flex h-full items-center justify-center text-[13px] text-ink-3">
              正在加载只读预览…
            </div>
          ) : !data ? null : data.previewKind === 'image' && data.mediaUrl ? (
            <div className="flex h-full items-center justify-center">
              <img
                src={data.mediaUrl}
                alt={data.name}
                className="max-h-full max-w-full rounded-card border border-line bg-surface object-contain"
              />
            </div>
          ) : data.previewKind === 'pdf' && data.mediaUrl ? (
            <div className="flex h-full flex-col gap-3">
              <iframe
                src={data.mediaUrl}
                title={data.name}
                className="w-full flex-1 rounded-card border border-line bg-surface"
              />
              {data.textContent && (
                <details className="rounded-ctl border border-line bg-surface p-3 text-[12px]">
                  <summary className="cursor-pointer font-medium text-ink-2">
                    查看已提取的 PDF 索引文本
                  </summary>
                  <pre className="code-block mt-2 max-h-48 p-3">{data.textContent}</pre>
                </details>
              )}
            </div>
          ) : data.previewKind === 'directory' && data.dirEntries ? (
            <div className="space-y-1.5">
              <div className="mb-2 text-[12px] text-ink-3">
                目录包含 {data.dirEntries.length} 项（只读浏览）
              </div>
              {data.dirEntries.map((entry) => (
                <div
                  key={entry.path}
                  onClick={() => onSelectPath?.(entry.path)}
                  className="flex cursor-pointer items-center gap-3 rounded-ctl border border-line-soft bg-surface px-3 py-2 transition-[border-color,background-color] duration-200 hover:border-accent"
                >
                  {entry.isDir ? (
                    <Folder className="h-4 w-4 shrink-0 text-warn" />
                  ) : (
                    <FileText className="h-4 w-4 shrink-0 text-ink-4" />
                  )}
                  <span className="flex-1 truncate text-[13px] text-ink-1">{entry.name}</span>
                  {!entry.isDir && (
                    <span className="num font-mono text-[11.5px] text-ink-4">
                      {formatBytes(entry.size)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          ) : data.previewKind === 'text' && data.textContent ? (
            <div>
              {data.truncated && (
                <div className="mb-3 rounded-ctl bg-warn-soft px-3 py-2 text-[12px] text-warn">
                  文件较长，当前仅展示前 30,000 字符只读预览。
                </div>
              )}
              <pre className="whitespace-pre-wrap break-words rounded-ctl border border-line bg-surface p-4 font-mono text-[12.5px] leading-relaxed text-ink-2">
                {data.textContent}
              </pre>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-ink-3">
              <FileTypeIcon type={data.fileType} className="h-10 w-10 opacity-70" />
              <div className="max-w-md text-[13px]">{data.error || '无法预览该文件'}</div>
              {data.exists && (
                <button
                  onClick={handleOpen}
                  className="btn btn-sm btn-primary"
                >
                  使用 Windows 默认程序打开
                </button>
              )}
            </div>
          )}
        </div>

        {data && (
          <div className="hairline-t flex items-center justify-between bg-surface px-5 py-2.5 text-[12px] text-ink-3">
            <span>
              状态：{data.exists ? '本地文件有效（只读安全预览）' : '文件已丢失/离线'}
            </span>
            <span className="num">
              {data.fileType !== 'folder' ? `大小：${formatBytes(data.size)} · ` : ''}
              {data.mtime ? `修改时间：${new Date(data.mtime).toLocaleString('zh-CN')}` : ''}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
