import React, { useState } from 'react';
import {
  Bookmark,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  FileEdit,
  FileText,
  FolderSearch,
  Globe,
  ListTodo,
  Loader2,
  Search,
  ShieldAlert,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { AgentMessagePart } from '@shared/types';
import { SimpleMarkdown } from './SimpleMarkdown';

export const DiffViewer: React.FC<{ diff: string; maxHeightClass?: string }> = React.memo(({
  diff,
  maxHeightClass = 'max-h-52',
}) => {
  const lines = diff.split(/\r?\n/);
  return (
    <pre
      className={`overflow-auto whitespace-pre-wrap break-all rounded-ctl border border-line bg-surface-2 p-2.5 font-mono text-[11px] leading-relaxed text-ink-2 ${maxHeightClass}`}
    >
      {lines.map((line, i) => {
        const cls = line.startsWith('+++') || line.startsWith('---')
          ? 'font-semibold text-ink-4'
          : line.startsWith('+')
          ? 'block bg-positive-soft px-1 -mx-1 text-positive'
          : line.startsWith('-')
          ? 'block bg-danger-soft px-1 -mx-1 text-danger'
          : 'text-ink-2';
        return (
          <span key={i} className={cls}>
            {line}
            {'\n'}
          </span>
        );
      })}
    </pre>
  );
});

function toolIcon(name: string) {
  if (name === 'run_command') return <Terminal className="h-3.5 w-3.5 shrink-0 text-info" />;
  if (name === 'edit_file' || name === 'write_file' || name === 'file_manage') {
    return <FileEdit className="h-3.5 w-3.5 shrink-0 text-warn" />;
  }
  if (name === 'read_file') return <FileText className="h-3.5 w-3.5 shrink-0 text-positive" />;
  if (name === 'glob_files' || name === 'inspect_directory') {
    return <FolderSearch className="h-3.5 w-3.5 shrink-0 text-positive" />;
  }
  if (name === 'grep_search' || name === 'search_files') {
    return <Search className="h-3.5 w-3.5 shrink-0 text-accent" />;
  }
  if (name === 'web_search' || name === 'fetch_url') {
    return <Globe className="h-3.5 w-3.5 shrink-0 text-info" />;
  }
  if (name === 'save_memory') return <Bookmark className="h-3.5 w-3.5 shrink-0 text-accent" />;
  if (name === 'todo_write') return <ListTodo className="h-3.5 w-3.5 shrink-0 text-positive" />;
  return <Wrench className="h-3.5 w-3.5 shrink-0 text-ink-3" />;
}

function formatDuration(ms?: number): string {
  if (!ms || ms < 50) return '';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

const ThinkingBlock: React.FC<{
  part: Extract<AgentMessagePart, { type: 'thinking' }>;
  defaultExpanded?: boolean;
}> = ({ part, defaultExpanded = false }) => {
  const [open, setOpen] = useState(defaultExpanded || part.status === 'streaming');
  const isStreaming = part.status === 'streaming';

  return (
    <div className="rounded-card border border-accent/20 bg-accent-soft/40 px-3 py-2 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full select-none items-center justify-between gap-2 text-left transition-colors duration-200"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium">
          {isStreaming ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
          ) : (
            <Brain className="h-3.5 w-3.5 shrink-0 text-accent" />
          )}
          <span className="truncate text-ink-1">
            {isStreaming ? `第 ${part.round} 轮深度思考中…` : `第 ${part.round} 轮思考`}
          </span>
          <span className="num shrink-0 text-[11px] font-normal text-ink-4">
            · {part.text.length} 字{part.durationMs ? ` · ${formatDuration(part.durationMs)}` : ''}
          </span>
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        )}
      </button>
      {open && (
        <div className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap border-t border-accent/15 pt-2 text-[12px] leading-relaxed text-ink-3">
          {part.text}
        </div>
      )}
    </div>
  );
};

const ToolBlock: React.FC<{
  part: Extract<AgentMessagePart, { type: 'tool' }>;
}> = ({ part }) => {
  const [open, setOpen] = useState(false);

  const statusBadge =
    part.status === 'running' ? (
      <span className="badge badge-warn">
        <Loader2 className="animate-spin" /> 执行中
      </span>
    ) : part.status === 'waiting_approval' ? (
      <span className="badge badge-warn font-semibold">
        <ShieldAlert /> 等待批准
      </span>
    ) : part.status === 'rejected' ? (
      <span className="badge badge-neutral">已拒绝</span>
    ) : part.status === 'error' ? (
      <span className="badge badge-danger">
        <XCircle /> 失败
      </span>
    ) : (
      <span className="badge badge-positive">
        <CheckCircle2 /> 完成
      </span>
    );

  return (
    <div className="rounded-card border border-line-soft bg-surface-2 px-3 py-2 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {toolIcon(part.name)}
          <span className="truncate font-medium text-ink-1">{part.label}</span>
          {statusBadge}
          {part.durationMs != null && part.durationMs >= 50 && (
            <span className="num shrink-0 font-mono text-[10px] text-ink-4">
              {formatDuration(part.durationMs)}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-ink-4">
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </div>
      </button>

      {!open && part.summary && (
        <div className="mt-1 truncate pl-5 text-[11px] text-ink-3">{part.summary}</div>
      )}

      {open && (
        <div className="mt-2 space-y-2 border-t border-line-soft pt-2">
          <div className="text-[11px] text-ink-3">
            <span className="font-mono text-accent">{part.name}</span>
            {part.summary ? ` · ${part.summary}` : ''}
          </div>
          {part.args && Object.keys(part.args).length > 0 && (
            <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-ctl border border-line-soft bg-surface-3 p-2 font-mono text-[11px] text-ink-2">
              {JSON.stringify(part.args, null, 2)}
            </pre>
          )}
          {part.diff && <DiffViewer diff={part.diff} maxHeightClass="max-h-48" />}
          {part.output && (
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-ctl border border-line-soft bg-surface-3 p-2.5 font-mono text-[11px] text-ink-2">
              {part.output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

type ToolPart = Extract<AgentMessagePart, { type: 'tool' }>;

/** Non-mutating tools: consecutive runs of these collapse into one capsule. */
const READ_ONLY_TOOLS = new Set([
  'read_file',
  'glob_files',
  'inspect_directory',
  'grep_search',
  'search_files',
  'list_files',
  'web_search',
  'fetch_url',
]);

const ExplorationCapsule: React.FC<{ parts: ToolPart[] }> = ({ parts }) => {
  const [open, setOpen] = useState(false);
  const running = parts.some((p) => p.status === 'running');
  const labels = Array.from(new Set(parts.map((p) => p.label))).slice(0, 3);
  const totalMs = parts.reduce((sum, p) => sum + (p.durationMs ?? 0), 0);

  return (
    <div className="rounded-card border border-line-soft bg-surface-2 px-3 py-2 text-xs">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          {running ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
          ) : (
            <FolderSearch className="h-3.5 w-3.5 shrink-0 text-positive" />
          )}
          <span className="shrink-0 font-medium text-ink-1">
            探索摘要 · {parts.length} 项只读操作
          </span>
          <span className="truncate text-[11px] text-ink-4">
            {labels.join('、')}
            {parts.length > labels.length ? '…' : ''}
          </span>
          {totalMs >= 50 && (
            <span className="num shrink-0 font-mono text-[10px] text-ink-4">
              {formatDuration(totalMs)}
            </span>
          )}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-4" />
        )}
      </button>
      {open && (
        <div className="mt-2 space-y-2 border-t border-line-soft pt-2">
          {parts.map((p) => (
            <ToolBlock key={p.id} part={p} />
          ))}
        </div>
      )}
    </div>
  );
};

const TodoBlock: React.FC<{ part: Extract<AgentMessagePart, { type: 'todo' }> }> = ({ part }) => {
  const doneCount = part.items.filter((i) => i.status === 'completed').length;
  return (
    <div className="space-y-1.5 rounded-card border border-positive/20 bg-positive-soft/40 px-3 py-2.5 text-xs">
      <div className="flex items-center justify-between font-semibold text-ink-1">
        <span className="inline-flex items-center gap-1.5">
          <ListTodo className="h-3.5 w-3.5 text-positive" /> 任务执行清单
        </span>
        <span className="num font-mono text-[11px] text-ink-3">
          {doneCount}/{part.items.length}
        </span>
      </div>
      <div className="space-y-1">
        {part.items.map((it) => (
          <div key={it.id} className="flex items-start gap-2 text-[12px]">
            {it.status === 'completed' ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-positive" />
            ) : it.status === 'in_progress' ? (
              <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-warn" />
            ) : (
              <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-4" />
            )}
            <span className={it.status === 'completed' ? 'text-ink-4 line-through' : 'text-ink-2'}>
              {it.content}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export const AgentTimelineParts: React.FC<{
  parts: AgentMessagePart[];
  isLive?: boolean;
}> = React.memo(({ parts, isLive = false }) => {
  // Collapse runs of read-only tool calls into a single exploration capsule.
  const blocks = React.useMemo(() => {
    const out: Array<
      | { kind: 'part'; part: AgentMessagePart }
      | { kind: 'explore'; parts: ToolPart[] }
    > = [];
    let run: ToolPart[] = [];
    const flush = () => {
      if (run.length >= 3) out.push({ kind: 'explore', parts: run });
      else for (const p of run) out.push({ kind: 'part', part: p });
      run = [];
    };
    for (const part of parts) {
      if (part.type === 'tool' && READ_ONLY_TOOLS.has(part.name)) {
        run.push(part);
        continue;
      }
      flush();
      out.push({ kind: 'part', part });
    }
    flush();
    return out;
  }, [parts]);

  return (
    <div className="space-y-2.5">
      {blocks.map((block, idx) => {
        if (block.kind === 'explore') {
          return <ExplorationCapsule key={`explore-${block.parts[0].id}`} parts={block.parts} />;
        }
        const part = block.part;
        if (part.type === 'thinking') {
          const isLatestLive = isLive && idx === blocks.length - 1;
          return <ThinkingBlock key={part.id} part={part} defaultExpanded={isLatestLive} />;
        }
        if (part.type === 'tool') {
          return <ToolBlock key={part.id} part={part} />;
        }
        if (part.type === 'todo') {
          return <TodoBlock key={part.id} part={part} />;
        }
        if (part.type === 'text' && part.text.trim()) {
          return (
            <div key={part.id} className="pt-0.5">
              <SimpleMarkdown content={part.text} />
            </div>
          );
        }
        return null;
      })}
    </div>
  );
});
