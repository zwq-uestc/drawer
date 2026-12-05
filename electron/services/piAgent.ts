import fs from 'node:fs';
import path from 'node:path';
import { Agent } from '@mariozechner/pi-agent-core';
import type { AgentEvent, AgentMessage, AgentTool } from '@mariozechner/pi-agent-core';
import { streamSimple } from '@mariozechner/pi-ai';
import type { AssistantMessage, ImageContent, Model, TextContent, ThinkingLevel } from '@mariozechner/pi-ai';
import { Type } from 'typebox';
import type {
  AIModelConfig,
  AgentLiveState,
  AgentMessagePart,
  AgentPendingApproval,
  AgentProposal,
  AgentTodoItem,
  AgentToolTrace,
  AgentTurnUsage,
  AppSettings,
  ApprovalDecision,
  ChatAttachment,
  ChatMessage,
  ReasoningEffort,
} from '../../shared/types';
import { type DrawerDatabase, formatIsoDate, formatMonthLabel } from '../db/database';
import {
  applySurgicalEdit,
  buildUnifiedDiffSnippet,
  fetchUrlText,
  getCommandAllowScope,
  globFiles,
  grepSearch,
  isStrictlyReadOnlyCommand,
  readFileWithLines,
  runPowerShellUtf8,
  validateAndPreviewEdit,
  webSearch,
} from './agentTools';
import { redactSecrets } from './extractor';
import { classifyUnarchivedNoise, groupUnarchivedFiles, parseCsvList, summarizeNoise } from './archiveTriage';
import { executeArchiveFiles, type ArchiveFilesParams } from './archiveService';
import type { WorkspaceScanner } from './scanner';
import type { HybridSearchService } from './search';

export const MAX_AGENT_ROUNDS = 1000;

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function isAnthropicNative(model: AIModelConfig): boolean {
  return model.provider === 'claude' && /anthropic\.com/i.test(model.baseUrl);
}

function sanitizeSnippetForCloud(text: string, settings: AppSettings): string {
  if (settings.privacyMode === 'metadata_only') return '[隐私模式：仅发送文件名与路径元数据]';
  const maxLen =
    settings.privacyMode === 'full_excerpt'
      ? Math.max(settings.maxSnippetChars, 3200)
      : settings.maxSnippetChars;
  return redactSecrets(text).slice(0, maxLen);
}

function toPiReasoning(effort?: ReasoningEffort): ThinkingLevel | undefined {
  if (!effort || effort === 'off') return undefined;
  if (effort === 'max') return 'xhigh';
  return effort;
}

function reasoningFormatFor(model: AIModelConfig): 'openai' | 'deepseek' | 'qwen' | 'openrouter' {
  const hay = `${model.modelId} ${model.provider} ${model.baseUrl}`.toLowerCase();
  if (/openrouter/.test(hay)) return 'openrouter';
  if (/deepseek/.test(hay)) return 'deepseek';
  if (/qwen|qwq|dashscope/.test(hay)) return 'qwen';
  return 'openai';
}

export function buildPiModel(model: AIModelConfig, contextWindowTokens?: number): Model<any> {
  const baseUrl = normalizeBaseUrl(model.baseUrl);
  const contextWindow =
    Number.isFinite(contextWindowTokens) && Number(contextWindowTokens) >= 8000
      ? Math.floor(Number(contextWindowTokens))
      : 409600;
  if (isAnthropicNative(model)) {
    return {
      id: model.modelId,
      name: model.name,
      api: 'anthropic-messages',
      provider: 'anthropic',
      baseUrl,
      reasoning: true,
      input: ['text', 'image'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: Math.min(contextWindow, 200000),
      maxTokens: 64000,
    };
  }

  const isReasoningFamily = /deepseek|r1|kimi|qwen|qwq|o1|o3|o4|gpt-5|gemini|claude/i.test(
    `${model.modelId} ${model.provider}`
  );

  return {
    id: model.modelId,
    name: model.name,
    api: 'openai-completions',
    provider: 'custom',
    baseUrl,
    reasoning: isReasoningFamily,
    input: ['text', 'image'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: Math.min(64000, contextWindow),
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsStrictMode: false,
      supportsReasoningEffort: isReasoningFamily,
      thinkingFormat: reasoningFormatFor(model),
      maxTokensField: 'max_tokens',
      supportsUsageInStreaming: true,
      requiresReasoningContentOnAssistantMessages: /deepseek/i.test(`${model.modelId} ${model.provider}`),
    },
  };
}

function estimatePiTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef)
    ) {
      cjk++;
    }
  }
  return Math.max(1, Math.ceil(cjk + Math.max(0, text.length - cjk) / 4));
}

function estimatePiMessageTokens(message: AgentMessage): number {
  const m = message as unknown as Record<string, unknown>;
  const content = m.content;
  let text = '';
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    for (const raw of content) {
      if (!raw || typeof raw !== 'object') continue;
      const b = raw as Record<string, unknown>;
      if (b.type === 'text' && typeof b.text === 'string') text += b.text;
      else if (b.type === 'thinking' && typeof b.thinking === 'string') text += b.thinking;
      else if (b.type === 'toolCall') {
        text += `${String(b.name ?? '')}${JSON.stringify(b.arguments ?? {})}`;
      }
    }
  }
  return estimatePiTextTokens(text) + 12;
}

function estimatePiContextTokens(messages: AgentMessage[]): number {
  let total = 0;
  for (const m of messages) total += estimatePiMessageTokens(m);
  return total;
}

export function formatToolLabel(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'run_command':
      return `执行命令：${String(args.command || '').slice(0, 64)}`;
    case 'read_file': {
      const base = path.basename(String(args.file_path || ''));
      const range =
        args.start_line || args.end_line ? ` (L${args.start_line ?? 1}-${args.end_line ?? ''})` : '';
      return `读取文件 ${base}${range}`;
    }
    case 'edit_file':
      return `编辑文件 ${path.basename(String(args.file_path || ''))}`;
    case 'write_file':
      return `写入文件 ${path.basename(String(args.file_path || ''))}`;
    case 'file_manage':
      return `文件操作 (${String(args.kind || '')}) ${path.basename(String(args.source_path || ''))}`;
    case 'inspect_directory':
      return `查看目录 ${String(args.dir_path || '')}`;
    case 'glob_files':
      return `查找文件 ${String(args.pattern || '*')} @ ${path.basename(String(args.dir_path || '')) || String(args.dir_path || '')}`;
    case 'grep_search':
      return `搜索内容「${String(args.query || '').slice(0, 30)}」`;
    case 'web_search':
      return `联网搜索「${String(args.query || '').slice(0, 32)}」`;
    case 'fetch_url':
      return `抓取网页 ${String(args.url || '').slice(0, 48)}`;
    case 'todo_write':
      return '更新任务进度清单';
    case 'save_memory':
      return `记住长期偏好：${String(args.content || '').slice(0, 28)}`;
    case 'list_drawers':
      return '查看已有工作抽屉';
    case 'get_drawer_detail':
      return `查看抽屉 #${args.drawer_id} 详情`;
    case 'search_files':
      return `本地混合检索「${String(args.query || '').slice(0, 24)}」`;
    case 'list_unarchived_files':
      return `查看未归档文件${args.query ? `「${String(args.query).slice(0, 20)}」` : ''}`;
    case 'archive_files': {
      const target =
        (args.new_drawer as { name?: string } | undefined)?.name ||
        args.drawer_name ||
        (args.drawer_id ? `抽屉 #${args.drawer_id}` : '虚拟抽屉');
      const count = Array.isArray(args.items) ? args.items.length : undefined;
      return `批量归档${count ? ` ${count} 项` : ''} → ${String(target).slice(0, 28)}`;
    }
    case 'list_project_candidates':
      return `读取全盘候选项目${args.drive ? ` (${args.drive})` : ''}`;
    case 'rescan_workspace':
      return args.scope === 'roots' ? '重新扫描已授权目录' : '执行全盘极速重新扫描';
    case 'propose_drawer_action':
      return `生成抽屉建议：${String(args.title || '')}`;
    default:
      return `调用工具 ${name}`;
  }
}

/**
 * Rehydrates native Pi Agent Core messages from SQLite (100% lossless when pi_transcript_json exists,
 * with clean fallback reconstruction from chat_messages after /compact or legacy sessions).
 */
export function rehydratePiMessages(
  db: DrawerDatabase,
  sessionId: string,
  existingMsgs: ChatMessage[],
  piModel: Model<any>
): AgentMessage[] {
  const savedTranscript = db.getSessionPiTranscript(sessionId);
  if (savedTranscript.length > 0) {
    return savedTranscript as AgentMessage[];
  }

  // Fallback reconstruction from ChatMessage[] (e.g. after /compact or edit/regenerate)
  const rebuilt: AgentMessage[] = [];
  const now = Date.now();
  for (const m of existingMsgs.slice(-24)) {
    if (m.role === 'user') {
      let text = m.content;
      if (m.attachments && m.attachments.length > 0) {
        const notes = m.attachments.map((a) =>
          a.kind === 'image'
            ? `[历史附带图片：${a.name}]`
            : `[历史附带文件：${a.name}${a.extractedText ? `\n${a.extractedText.slice(0, 2000)}` : ''}]`
        );
        text = `${text}\n${notes.join('\n')}`;
      }
      rebuilt.push({ role: 'user', content: text, timestamp: now });
      continue;
    }

    if (m.parts && m.parts.length > 0) {
      const rounds = new Map<
        number,
        { texts: string[]; tools: Array<Extract<AgentMessagePart, { type: 'tool' }>> }
      >();
      for (const p of m.parts) {
        const r = p.round || 1;
        const b = rounds.get(r) ?? { texts: [], tools: [] };
        if (p.type === 'text' && p.text.trim()) b.texts.push(p.text.trim());
        else if (p.type === 'tool' && p.round > 0) b.tools.push(p);
        rounds.set(r, b);
      }

      for (const rk of Array.from(rounds.keys()).sort((a, b) => a - b)) {
        const b = rounds.get(rk)!;
        const contentBlocks: AssistantMessage['content'] = [];
        if (b.texts.length > 0) {
          contentBlocks.push({ type: 'text', text: b.texts.join('\n') });
        }
        for (const t of b.tools) {
          contentBlocks.push({
            type: 'toolCall',
            id: t.toolCallId,
            name: t.name,
            arguments: t.args ?? {},
          });
        }
        if (contentBlocks.length > 0) {
          rebuilt.push({
            role: 'assistant',
            content: contentBlocks,
            api: piModel.api,
            provider: piModel.provider,
            model: piModel.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: b.tools.length > 0 ? 'toolUse' : 'stop',
            timestamp: now,
          });
        }
        for (const t of b.tools) {
          rebuilt.push({
            role: 'toolResult',
            toolCallId: t.toolCallId,
            toolName: t.name,
            content: [{ type: 'text', text: (t.output || t.summary || '（无输出）').slice(0, 4500) }],
            isError: t.status === 'error' || t.status === 'rejected',
            timestamp: now,
          });
        }
      }
    } else {
      rebuilt.push({
        role: 'assistant',
        content: [{ type: 'text', text: m.content }],
        api: piModel.api,
        provider: piModel.provider,
        model: piModel.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'stop',
        timestamp: now,
      });
    }
  }
  return rebuilt;
}

export interface PiTurnDeps {
  db: DrawerDatabase;
  scanner: WorkspaceScanner;
  searchService: HybridSearchService;
  model: AIModelConfig;
  settings: AppSettings;
  sessionId: string;
  systemPrompt: string;
  userPromptText: string;
  attachments?: ChatAttachment[];
  existingMsgs: ChatMessage[];
  live: AgentLiveState;
  referencedPaths: Set<string>;
  proposals: AgentProposal[];
  toolTraces: AgentToolTrace[];
  excludeRescanTool?: boolean;
  emitProgress: (state: AgentLiveState) => void;
  requestApproval: (
    req: Omit<AgentPendingApproval, 'approvalId' | 'sessionId'>
  ) => Promise<ApprovalDecision>;
  executeFileOp: (
    op: NonNullable<AgentProposal['fileOp']>
  ) => Promise<{ ok: boolean; output: string }>;
  onAgentCreated: (agent: Agent) => void;
  /** Summarize old AgentMessages with the active model (shared by pre-run and mid-run compaction). */
  summarizeContext?: (messages: AgentMessage[], previousSummary?: string) => Promise<string>;
}

interface ToolDetails {
  summary: string;
  diff?: string;
  rejected?: boolean;
}

export async function runPiAgentTurn(deps: PiTurnDeps): Promise<{
  transcript: AgentMessage[];
  usage: AgentTurnUsage;
  aborted: boolean;
  errorMessage?: string;
}> {
  const {
    db,
    scanner,
    searchService,
    model,
    settings,
    sessionId,
    systemPrompt,
    userPromptText,
    attachments,
    existingMsgs,
    live,
    referencedPaths,
    proposals,
    toolTraces,
    excludeRescanTool,
    emitProgress,
    requestApproval,
    executeFileOp,
    onAgentCreated,
    summarizeContext,
  } = deps;

  const piModel = buildPiModel(model, settings.contextWindowTokens);
  const initialMessages = rehydratePiMessages(db, sessionId, existingMsgs, piModel);

  const toolPartMap = new Map<string, Extract<AgentMessagePart, { type: 'tool' }>>();
  const toolStartMap = new Map<string, number>();
  const pendingDiffMap = new Map<string, string>();
  let currentRound = 0;

  const tools: Array<
    Omit<AgentTool<any, ToolDetails>, 'execute'> & {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      execute: (toolCallId: string, params: any, signal?: AbortSignal) => Promise<{
        content: (TextContent | ImageContent)[];
        details: ToolDetails;
      }>;
    }
  > = [
    {
      name: 'run_command',
      label: '执行本机命令',
      description:
        '在用户 Windows 电脑上执行 PowerShell 命令（UTF-8 输出无乱码）。只读查询在「帮我批准」模式下自动放行；写操作/脚本运行会自动弹出底部批准栏由用户确认（完全访问模式下直接执行）。',
      executionMode: 'sequential',
      parameters: Type.Object({
        command: Type.String({ description: '要执行的完整 PowerShell 命令' }),
        cwd: Type.Optional(Type.String({ description: '可选工作目录路径' })),
        reason: Type.Optional(Type.String({ description: '简述执行目的' })),
      }),
      execute: async (_id, params: { command: string; cwd?: string }) => {
        const res = await runPowerShellUtf8(params.command, params.cwd, 30000);
        const summary = res.ok ? `执行完成（${res.output.length} 字符输出）` : '命令返回错误';
        if (!res.ok) throw new Error(res.output);
        return { content: [{ type: 'text', text: res.output }], details: { summary } };
      },
    },
    {
      name: 'read_file',
      label: '读取文件',
      description:
        '读取本机文件内容。代码/文本文件支持 start_line 和 end_line 分段带行号精准阅读；同时支持解析 Word(.docx)/Excel(.xlsx)/PPT(.pptx)/PDF。自动拦截密钥文件。',
      executionMode: 'parallel',
      parameters: Type.Object({
        file_path: Type.String({ description: '文件完整路径' }),
        start_line: Type.Optional(Type.Number({ description: '可选起始行号（从 1 开始）' })),
        end_line: Type.Optional(Type.Number({ description: '可选结束行号（默认 250 行）' })),
      }),
      execute: async (_id, params: { file_path: string; start_line?: number; end_line?: number }) => {
        const res = await readFileWithLines(params.file_path, settings, params.start_line, params.end_line);
        if (res.ok) referencedPaths.add(path.resolve(params.file_path));
        if (!res.ok) throw new Error(res.output);
        return { content: [{ type: 'text', text: res.output }], details: { summary: res.summary } };
      },
    },
    {
      name: 'edit_file',
      label: '编辑文件',
      description:
        '精准局部编辑本机文本/代码文件（查找 old_string 替换为 new_string），会自动生成红绿 Diff 预览，由用户批准后写入。修改前请先用 read_file 确认上下文。',
      executionMode: 'sequential',
      parameters: Type.Object({
        file_path: Type.String({ description: '要修改的文件完整路径' }),
        old_string: Type.String({ description: '文件中原封不动的旧文本片段' }),
        new_string: Type.String({ description: '替换后的新文本片段' }),
        replace_all: Type.Optional(Type.Boolean({ description: '是否替换全部匹配项，默认 false' })),
        reason: Type.Optional(Type.String({ description: '修改说明' })),
      }),
      execute: async (
        _id,
        params: { file_path: string; old_string: string; new_string: string; replace_all?: boolean }
      ) => {
        const fp = path.resolve(params.file_path);
        const applied = applySurgicalEdit(fp, params.old_string, params.new_string, Boolean(params.replace_all));
        if (!applied.ok) throw new Error(applied.output);
        referencedPaths.add(fp);
        return {
          content: [{ type: 'text', text: applied.output }],
          details: { summary: `已修改 ${path.basename(fp)}`, diff: applied.diff },
        };
      },
    },
    {
      name: 'write_file',
      label: '写入文件',
      description: '新建文件或完整覆写文本文件内容（带 Diff 预览与权限审批）。',
      executionMode: 'sequential',
      parameters: Type.Object({
        file_path: Type.String({ description: '目标文件完整路径' }),
        content: Type.String({ description: '完整文件内容' }),
        reason: Type.Optional(Type.String({ description: '创建或写入说明' })),
      }),
      execute: async (toolCallId, params: { file_path: string; content: string }) => {
        const fp = path.resolve(params.file_path);
        const res = await executeFileOp({ kind: 'write_file', sourcePath: fp, content: params.content });
        if (!res.ok) throw new Error(res.output);
        referencedPaths.add(fp);
        return {
          content: [{ type: 'text', text: res.output }],
          details: { summary: `已写入 ${path.basename(fp)}`, diff: pendingDiffMap.get(toolCallId) },
        };
      },
    },
    {
      name: 'file_manage',
      label: '本机文件管理',
      description: '对本机文件/目录执行管理操作（mkdir / rename / move / copy / trash）。',
      executionMode: 'sequential',
      parameters: Type.Object({
        kind: Type.Union([
          Type.Literal('mkdir'),
          Type.Literal('rename'),
          Type.Literal('move'),
          Type.Literal('copy'),
          Type.Literal('trash'),
        ]),
        source_path: Type.String({ description: '源路径或要创建的目录路径' }),
        target_path: Type.Optional(Type.String({ description: '目标路径' })),
        reason: Type.Optional(Type.String({ description: '操作说明' })),
      }),
      execute: async (
        _id,
        params: { kind: 'mkdir' | 'rename' | 'move' | 'copy' | 'trash'; source_path: string; target_path?: string }
      ) => {
        const src = path.resolve(params.source_path);
        const dst = params.target_path ? path.resolve(params.target_path) : undefined;
        const res = await executeFileOp({ kind: params.kind, sourcePath: src, targetPath: dst });
        if (!res.ok) throw new Error(res.output);
        referencedPaths.add(dst || src);
        return { content: [{ type: 'text', text: res.output }], details: { summary: res.output } };
      },
    },
    {
      name: 'inspect_directory',
      label: '查看目录',
      description: '以 UTF-8 只读方式查看本机某个真实目录内的文件和子目录列表（含类型与大小）',
      executionMode: 'parallel',
      parameters: Type.Object({
        dir_path: Type.String({ description: '目录完整路径，如 D:\\Projects' }),
        limit: Type.Optional(Type.Number({ description: '最多返回条数，默认 80' })),
      }),
      execute: async (_id, params: { dir_path: string; limit?: number }) => {
        const dirPath = path.resolve(params.dir_path);
        const limit = Math.min(Number(params.limit || 80), 200);
        if (!fs.existsSync(dirPath)) throw new Error(`目录不存在：${dirPath}`);
        const entries = fs
          .readdirSync(dirPath, { withFileTypes: true })
          .slice(0, limit)
          .map((e) => {
            let size: number | undefined;
            if (e.isFile()) {
              try {
                size = fs.statSync(path.join(dirPath, e.name)).size;
              } catch {
                // ignore
              }
            }
            return { name: e.name, type: e.isDirectory() ? 'dir' : 'file', size };
          });
        referencedPaths.add(dirPath);
        return {
          content: [{ type: 'text', text: JSON.stringify({ dirPath, count: entries.length, entries }) }],
          details: { summary: `${dirPath}（${entries.length} 项）` },
        };
      },
    },
    {
      name: 'glob_files',
      label: '按通配符查找文件',
      description: '按文件名通配符（如 *.tsx、**/*.pdf、*报价*）递归快速查找指定目录下的文件，自动跳过 node_modules 和 .git',
      executionMode: 'parallel',
      parameters: Type.Object({
        dir_path: Type.String({ description: '起始搜索目录' }),
        pattern: Type.String({ description: '通配符模式，例如 *.md 或 *合同*' }),
        limit: Type.Optional(Type.Number({ description: '最多返回数量，默认 60' })),
      }),
      execute: async (_id, params: { dir_path: string; pattern: string; limit?: number }) => {
        const res = globFiles(params.dir_path, params.pattern, params.limit ?? 60);
        if (!res.ok) throw new Error(res.error || '查找失败');
        for (const m of res.matches.slice(0, 6)) referencedPaths.add(m);
        return {
          content: [{ type: 'text', text: res.matches.length > 0 ? res.matches.join('\n') : '（未找到匹配文件）' }],
          details: { summary: `命中 ${res.matches.length} 个文件（扫描 ${res.scannedDirs} 目录）` },
        };
      },
    },
    {
      name: 'grep_search',
      label: '搜索文件内容',
      description: '在指定目录或文件内高速搜索文本/正则表达式内容，返回精确的「文件路径:行号: 匹配行」',
      executionMode: 'parallel',
      parameters: Type.Object({
        dir_path: Type.String({ description: '搜索目录或单个文件路径' }),
        query: Type.String({ description: '搜索关键词或正则表达式' }),
        is_regex: Type.Optional(Type.Boolean({ description: '是否按正则表达式匹配，默认 false' })),
        file_pattern: Type.Optional(Type.String({ description: '可选文件名过滤，如 *.ts 或 *.md' })),
        limit: Type.Optional(Type.Number({ description: '最多返回命中行数，默认 40' })),
      }),
      execute: async (
        _id,
        params: { dir_path: string; query: string; is_regex?: boolean; file_pattern?: string; limit?: number }
      ) => {
        const res = grepSearch(params.dir_path, params.query, {
          isRegex: Boolean(params.is_regex),
          filePattern: params.file_pattern,
          limit: params.limit ?? 40,
          excludedPatterns: settings.excludedPatterns,
        });
        if (!res.ok) throw new Error(res.error || '搜索失败');
        for (const h of res.hits.slice(0, 6)) referencedPaths.add(h.file);
        const text =
          res.hits.length > 0
            ? res.hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join('\n')
            : '（未找到匹配内容）';
        return {
          content: [{ type: 'text', text }],
          details: { summary: `命中 ${res.hits.length} 处（扫描 ${res.scannedFiles} 个文件）` },
        };
      },
    },
    {
      name: 'web_search',
      label: '联网搜索',
      description: '联网搜索互联网信息（返回网页标题、链接和摘要），适合查技术文档、开源项目或最新资料',
      executionMode: 'parallel',
      parameters: Type.Object({
        query: Type.String({ description: '搜索关键词' }),
        limit: Type.Optional(Type.Number({ description: '返回结果数，默认 6' })),
      }),
      execute: async (_id, params: { query: string; limit?: number }) => {
        const res = await webSearch(params.query, params.limit ?? 6);
        if (!res.ok) throw new Error(res.error || '联网搜索失败');
        const text = res.results
          .map((r, i) => `${i + 1}. ${r.title}\n   URL: ${r.url}\n   摘要: ${r.snippet}`)
          .join('\n\n');
        return {
          content: [{ type: 'text', text }],
          details: { summary: `通过 ${res.engine} 找到 ${res.results.length} 条网页结果` },
        };
      },
    },
    {
      name: 'fetch_url',
      label: '抓取网页正文',
      description: '抓取并提取指定网页 URL 的正文文本内容',
      executionMode: 'parallel',
      parameters: Type.Object({
        url: Type.String({ description: '完整的 http:// 或 https:// 网址' }),
      }),
      execute: async (_id, params: { url: string }) => {
        const res = await fetchUrlText(params.url);
        if (!res.ok) throw new Error(res.error || '抓取失败');
        return {
          content: [{ type: 'text', text: `${res.title ? `# ${res.title}\n\n` : ''}${res.content}` }],
          details: { summary: `已抓取「${res.title || params.url.slice(0, 40)}」（${res.content.length} 字）` },
        };
      },
    },
    {
      name: 'todo_write',
      label: '更新任务进度清单',
      description: '维护并实时更新当前复杂任务的步骤清单（Todo），让用户清晰看到进度',
      executionMode: 'parallel',
      parameters: Type.Object({
        items: Type.Array(
          Type.Object({
            id: Type.String(),
            content: Type.String(),
            status: Type.Union([
              Type.Literal('pending'),
              Type.Literal('in_progress'),
              Type.Literal('completed'),
            ]),
          })
        ),
      }),
      execute: async (_id, params: { items: AgentTodoItem[] }) => {
        const items = params.items ?? [];
        live.todos = items;
        live.parts.push({
          id: `todo_r${currentRound}_${Date.now()}`,
          type: 'todo',
          round: currentRound || 1,
          items,
        });
        emitProgress(live);
        const done = items.filter((i) => i.status === 'completed').length;
        return {
          content: [{ type: 'text', text: JSON.stringify({ ok: true, completed: done, total: items.length }) }],
          details: { summary: `任务清单已更新（已完成 ${done}/${items.length}）` },
        };
      },
    },
    {
      name: 'save_memory',
      label: '存入长期记忆',
      description: '将用户明确表达的长期工作习惯、目录偏好或规则保存到跨会话长期记忆中（后续所有新对话自动生效）',
      executionMode: 'parallel',
      parameters: Type.Object({
        content: Type.String({ description: '简洁明确的长期记忆内容' }),
        category: Type.Optional(Type.String({ description: '分类，如 偏好 / 目录习惯 / 工作规范' })),
      }),
      execute: async (_id, params: { content: string; category?: string }) => {
        const saved = db.addAgentMemory(params.content, params.category || '偏好', 'agent');
        return {
          content: [{ type: 'text', text: JSON.stringify({ saved: true, memory: saved }) }],
          details: { summary: `已存入长期记忆 [${saved.category}]` },
        };
      },
    },
    {
      name: 'list_drawers',
      label: '查看已有工作抽屉',
      description: '列出本机所有已建立的虚拟工作抽屉（名称、分类、日期、简介、关联项数）',
      executionMode: 'parallel',
      parameters: Type.Object({
        category: Type.Optional(Type.String({ description: '可选分类过滤' })),
      }),
      execute: async (_id, params: { category?: string }) => {
        const drawers = db.listDrawers({ category: params.category });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                drawers.map((d) => ({
                  id: d.id,
                  name: d.name,
                  category: d.category,
                  status: d.status,
                  date: d.dateLabel,
                  itemCount: d.itemCount,
                  drives: d.drives,
                  description: d.description,
                }))
              ),
            },
          ],
          details: { summary: `找到 ${drawers.length} 个抽屉` },
        };
      },
    },
    {
      name: 'get_drawer_detail',
      label: '查看抽屉详情',
      description: '查看某个工作抽屉的详细关联文件与路径',
      executionMode: 'parallel',
      parameters: Type.Object({
        drawer_id: Type.Number({ description: '抽屉 ID' }),
      }),
      execute: async (_id, params: { drawer_id: number }) => {
        const drawer = db.getDrawer(Number(params.drawer_id));
        if (!drawer) throw new Error('未找到指定抽屉');
        for (const it of drawer.items ?? []) referencedPaths.add(it.filePath);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                id: drawer.id,
                name: drawer.name,
                category: drawer.category,
                description: drawer.description,
                items: (drawer.items ?? []).map((it) => ({
                  displayName: it.displayName,
                  filePath: it.filePath,
                  itemType: it.itemType,
                  exists: it.existsFlag,
                })),
              }),
            },
          ],
          details: { summary: `抽屉「${drawer.name}」（${drawer.itemCount} 项）` },
        };
      },
    },
    {
      name: 'search_files',
      label: '本地混合检索',
      description: '使用 Drawer 本地混合搜索引擎（文件名、路径、FTS5 全文与向量语义）检索本机已索引文件',
      executionMode: 'parallel',
      parameters: Type.Object({
        query: Type.String({ description: '关键词或自然语言描述' }),
        limit: Type.Optional(Type.Number({ description: '返回条数，默认 12' })),
      }),
      execute: async (_id, params: { query: string; limit?: number }) => {
        const res = searchService.searchLocal(params.query, 'hybrid', [], Math.min(params.limit ?? 12, 25));
        for (const h of res.files.slice(0, 8)) referencedPaths.add(h.file.path);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                drawers: res.drawers.slice(0, 6).map((d) => ({ id: d.id, name: d.name, category: d.category })),
                files: res.files.map((h) => ({
                  name: h.file.name,
                  path: h.file.path,
                  type: h.file.fileType,
                  modified: formatIsoDate(h.file.mtime),
                  drawers: h.drawerNames,
                  snippet: sanitizeSnippetForCloud(h.snippet, settings).slice(0, 220),
                })),
              }),
            },
          ],
          details: { summary: `命中 ${res.drawers.length} 个抽屉、${res.files.length} 个文件` },
        };
      },
    },
    {
      name: 'list_unarchived_files',
      label: '查看未归档文件',
      description:
        '从 Drawer 本地索引直接读取「尚未归档」的文件（毫秒级，不扫描磁盘）。默认按项目/目录聚合成组，并自动过滤 msys64、miniforge、node_modules、cargo registry、编译产物等工具链噪音；view="files" 可查看具体文件路径。支持 query / ext / file_type / dir_prefix / group_path 过滤。整理未归档工作或批量归档前必须先调用它，禁止用全盘扫描或 glob/grep 盲找未归档文件。',
      executionMode: 'parallel',
      parameters: Type.Object({
        view: Type.Optional(Type.Union([Type.Literal('groups'), Type.Literal('files')])),
        query: Type.Optional(Type.String({ description: '按文件名或路径关键词过滤' })),
        ext: Type.Optional(Type.String({ description: '扩展名过滤，逗号分隔，如 .md,.pdf,.docx' })),
        file_type: Type.Optional(
          Type.String({
            description:
              '文件类型过滤，逗号分隔：code/document/spreadsheet/presentation/pdf/image/design/video/audio/archive/other',
          })
        ),
        dir_prefix: Type.Optional(Type.String({ description: '只在某个目录前缀下查找' })),
        group_path: Type.Optional(Type.String({ description: 'groups 结果中的 path，只看该组内文件' })),
        include_noise: Type.Optional(Type.Boolean({ description: '是否包含工具链/编译产物噪音，默认 false' })),
        sort: Type.Optional(Type.Union([Type.Literal('recent'), Type.Literal('name'), Type.Literal('size')])),
        limit: Type.Optional(Type.Number({ description: 'groups 默认 40 组（最多 80）；files 默认 60 条（最多 200）' })),
        offset: Type.Optional(Type.Number({ description: 'groups / files 视图分页偏移' })),
      }),
      execute: async (
        _id,
        params: {
          view?: 'groups' | 'files';
          query?: string;
          ext?: string;
          file_type?: string;
          dir_prefix?: string;
          group_path?: string;
          include_noise?: boolean;
          sort?: 'recent' | 'name' | 'size';
          limit?: number;
          offset?: number;
        }
      ) => {
        const view = params.view === 'files' ? 'files' : 'groups';
        const filtered = db.listUnarchivedFilesFiltered({
          query: params.query,
          exts: parseCsvList(params.ext),
          fileTypes: parseCsvList(params.file_type),
          dirPrefix: params.group_path || params.dir_prefix,
          sort: params.sort ?? 'recent',
          limit: 200000,
        });
        const noise = summarizeNoise(filtered.items);
        const pool = params.include_noise
          ? filtered.items
          : filtered.items.filter((f) => !classifyUnarchivedNoise(f).noise);
        const noiseExcluded = filtered.items.length - pool.length;

        if (view === 'files') {
          const limit = Math.min(Math.max(Number(params.limit || 60), 1), 200);
          const offset = Math.max(Number(params.offset || 0), 0);
          const page = pool.slice(offset, offset + limit);
          for (const f of page.slice(0, 10)) referencedPaths.add(f.path);
          const payload = {
            view,
            unarchivedTotal: filtered.allTotal,
            matchedTotal: filtered.matchedTotal,
            workTotal: pool.length,
            noiseExcluded,
            offset,
            limit,
            items: page.map((f) => ({
              name: f.name,
              path: f.path,
              type: f.fileType,
              ext: f.ext,
              sizeKB: Math.round(f.size / 1024),
              modified: formatIsoDate(f.mtime),
              dir: f.dirPath,
            })),
            hint:
              filtered.allTotal === 0
                ? '当前索引没有未归档文件：请先让用户授权并扫描目录，再整理。'
                : pool.length === 0
                  ? '匹配到的文件全是工具链/系统噪音；可换关键词，或 include_noise=true 查看。'
                  : '可直接调用 archive_files 归档这些文件（用 items 精确列出，或 select 按条件批量选择）。',
          };
          return {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            details: {
              summary: `未归档 ${filtered.allTotal} 个 · 匹配 ${pool.length} 个工作文件（已滤除噪音 ${noiseExcluded}）`,
            },
          };
        }

        const candidates = db.listProjectCandidates(4000);
        const groupLimit = Math.min(Math.max(Number(params.limit || 40), 1), 80);
        const groupOffset = Math.max(Number(params.offset || 0), 0);
        const grouped = groupUnarchivedFiles(
          pool,
          candidates,
          groupLimit,
          groupOffset,
          params.sort === 'recent' ? 'recent' : 'count'
        );
        for (const g of grouped.groups.slice(0, 6)) referencedPaths.add(g.path);
        const payload = {
          view,
          unarchivedTotal: filtered.allTotal,
          matchedTotal: filtered.matchedTotal,
          workTotal: pool.length,
          noiseExcluded,
          noise: {
            count: noise.count,
            topRoots: noise.roots,
            reasons: noise.reasons,
          },
          totalGroups: grouped.totalGroups,
          groups: grouped.groups.map((g) => ({
            name: g.name,
            path: g.path,
            fileCount: g.fileCount,
            latest: g.latest,
            types: g.types.map((t) => `${t.type}:${t.count}`),
            samples: g.samples,
            isProject: g.isProject,
            markers: g.markers,
          })),
          hint:
            filtered.allTotal === 0
              ? '当前索引没有未归档文件：请先让用户授权并扫描目录，再整理。'
              : pool.length === 0
                ? '匹配到的文件全是工具链/系统噪音；可换关键词，或 include_noise=true 查看。'
                : '下一步：选择一组，用 archive_files 归档（select.group_path=该组 path；as_folders=true 可把项目目录整体关联进抽屉；不会移动任何文件）。',
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
          details: {
            summary: `未归档 ${filtered.allTotal} 个 · 工作文件 ${pool.length} 个（滤除噪音 ${noiseExcluded}）· ${grouped.totalGroups} 组`,
          },
        };
      },
    },
    {
      name: 'archive_files',
      label: '批量归档到虚拟抽屉',
      description:
        '把一个或多个未归档文件/文件夹批量关联进虚拟抽屉（只写抽屉索引，不移动、不重命名、不删除磁盘文件，可随时移除）。可复用已有抽屉（drawer_id 或 drawer_name），也可新建（new_drawer）。items 精确指定路径；或 select 从本地未归档索引按 query/ext/file_type/dir_prefix/group_path 自动选文件，as_folders=true 时按文件夹整体关联。默认跳过工具链/编译产物噪音。设置 to_none=true 时，不放入任何抽屉，而是把选中项归入 none（从“未归档”中隐藏，可在全盘发现页恢复）；此时不要传 drawer_id/drawer_name/new_drawer。这是低风险可撤销操作：用户要求整理/归档/归入 none 时直接分批执行，不要逐个询问，也不要只给建议。',
      executionMode: 'sequential',
      parameters: Type.Object({
        to_none: Type.Optional(
          Type.Boolean({
            description:
              '设为 true 时把选中项归入 none（不放入任何抽屉，不再出现在未归档中，可恢复）；不能与 drawer_id/drawer_name/new_drawer 同时使用',
          })
        ),
        drawer_id: Type.Optional(Type.Number({ description: '已有抽屉 ID（可用 list_drawers 获取）' })),
        drawer_name: Type.Optional(Type.String({ description: '已有抽屉名称（支持模糊匹配）' })),
        new_drawer: Type.Optional(
          Type.Object({
            name: Type.String({ description: '新抽屉名称' }),
            category: Type.Optional(Type.String({ description: '分类，如 软件开发/办公文档/学术论文' })),
            description: Type.Optional(Type.String({ description: '抽屉简介' })),
            tags: Type.Optional(Type.Array(Type.String({ description: '标签' }))),
          })
        ),
        items: Type.Optional(
          Type.Array(
            Type.Object({
              filePath: Type.String({ description: '文件或文件夹完整路径' }),
              displayName: Type.Optional(Type.String()),
              itemType: Type.Optional(Type.Union([Type.Literal('file'), Type.Literal('folder')])),
              role: Type.Optional(Type.String()),
            })
          )
        ),
        select: Type.Optional(
          Type.Object({
            query: Type.Optional(Type.String({ description: '文件名/路径关键词' })),
            ext: Type.Optional(Type.String({ description: '扩展名，逗号分隔，如 .md,.pdf' })),
            file_type: Type.Optional(Type.String({ description: '文件类型，逗号分隔' })),
            dir_prefix: Type.Optional(Type.String({ description: '目录前缀' })),
            group_path: Type.Optional(Type.String({ description: 'list_unarchived_files 分组 path' })),
            include_noise: Type.Optional(Type.Boolean({ description: '是否包含工具链噪音，默认 false' })),
            limit: Type.Optional(Type.Number({ description: '本批最多归档多少个文件，默认 300，最大 500' })),
          })
        ),
        as_folders: Type.Optional(
          Type.Boolean({
            description:
              '把选中文件按文件夹整体关联；配合 select.group_path 时直接归档该分组目录，否则归档各文件所在目录。默认 false 按文件关联',
          })
        ),
        note: Type.Optional(Type.String({ description: '写入抽屉时间线的归档说明' })),
        dry_run: Type.Optional(Type.Boolean({ description: '只预演，不写入；默认 false' })),
      }),
      execute: async (_id, params: ArchiveFilesParams) => {
        const result = await executeArchiveFiles(db, params);
        for (const p of result.referencedPaths) referencedPaths.add(p);
        return {
          content: [{ type: 'text', text: JSON.stringify(result.payload) }],
          details: { summary: result.summary },
        };
      },
    },
    {
      name: 'list_project_candidates',
      label: '读取全盘候选项目',
      description: '读取全盘扫描发现的独立无嵌套项目文件夹清单，支持按盘符（如 C: / D: / E:）或类型筛选',
      executionMode: 'parallel',
      parameters: Type.Object({
        drive: Type.Optional(Type.String({ description: '可选盘符过滤，例如 C: 或 D: 或 E:' })),
        kind: Type.Optional(
          Type.Union([Type.Literal('code_project'), Type.Literal('doc_folder'), Type.Literal('design_folder')])
        ),
        limit: Type.Optional(Type.Number({ description: '返回条数，默认 100，最大 300' })),
      }),
      execute: async (_id, params: { drive?: string; kind?: string; limit?: number }) => {
        const limit = Math.min(Number(params.limit || 100), 300);
        let list = db.listProjectCandidates(4000);
        if (params.drive?.trim()) {
          const target = params.drive.trim().toUpperCase().replace(/\\+$/, '');
          list = list.filter((c) => c.drive.toUpperCase() === target);
        }
        if (params.kind?.trim()) {
          list = list.filter((c) => c.kind === params.kind);
        }
        const sliced = list.slice(0, limit);
        for (const c of sliced.slice(0, 6)) referencedPaths.add(c.path);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                totalMatching: list.length,
                candidates: sliced.map((c) => ({
                  name: c.name,
                  kind: c.kind,
                  path: c.path,
                  drive: c.drive,
                  markers: c.markers,
                  fileCount: c.fileCount,
                  sampleFiles: c.sampleFiles,
                  updated: formatMonthLabel(c.latestMtime),
                  snippet: settings.privacyMode === 'metadata_only' ? '' : redactSecrets(c.snippet).slice(0, 80),
                })),
              }),
            },
          ],
          details: { summary: `返回 ${sliced.length} / ${list.length} 个独立候选项目` },
        };
      },
    },
    {
      name: 'propose_drawer_action',
      label: '生成虚拟抽屉建议',
      description: '生成一张虚拟抽屉整理建议卡片（不移动原文件），用户点击确认后创建或更新抽屉',
      executionMode: 'parallel',
      parameters: Type.Object({
        action: Type.Union([
          Type.Literal('create_drawer'),
          Type.Literal('add_items'),
          Type.Literal('update_drawer'),
        ]),
        title: Type.String(),
        reason: Type.String(),
        drawer_id: Type.Optional(Type.Number()),
        drawer_name: Type.Optional(Type.String()),
        category: Type.Optional(Type.String()),
        description: Type.Optional(Type.String()),
        tags: Type.Optional(Type.Array(Type.String())),
        items: Type.Optional(
          Type.Array(
            Type.Object({
              filePath: Type.String(),
              displayName: Type.Optional(Type.String()),
              itemType: Type.Optional(Type.Union([Type.Literal('file'), Type.Literal('folder')])),
              role: Type.Optional(Type.String()),
            })
          )
        ),
      }),
      execute: async (_id, params: Record<string, unknown>) => {
        const prop: AgentProposal = {
          id: `prop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          action: (params.action as AgentProposal['action']) || 'create_drawer',
          title: String(params.title || '新建虚拟抽屉建议'),
          reason: String(params.reason || ''),
          riskLevel: 'low',
          drawerId: params.drawer_id ? Number(params.drawer_id) : undefined,
          drawerName: params.drawer_name ? String(params.drawer_name) : undefined,
          category: params.category ? String(params.category) : '办公文档',
          description: params.description ? String(params.description) : '',
          tags: Array.isArray(params.tags) ? params.tags.map(String) : [],
          items: Array.isArray(params.items)
            ? (params.items as Array<Record<string, unknown>>)
                .filter((x) => typeof x.filePath === 'string')
                .map((x) => ({
                  filePath: String(x.filePath),
                  displayName: String(x.displayName || path.basename(String(x.filePath))),
                  itemType: x.itemType === 'folder' ? 'folder' : 'file',
                  role: x.role ? String(x.role) : 'AI 推荐关联',
                }))
            : [],
          applied: false,
        };
        proposals.push(prop);
        for (const it of prop.items ?? []) referencedPaths.add(it.filePath);
        return {
          content: [{ type: 'text', text: JSON.stringify({ queued: true, proposalId: prop.id }) }],
          details: { summary: `已生成抽屉建议：${prop.title}` },
        };
      },
    },
  ];

  // Only include rescan_workspace when we did NOT just finish a full-disk scan inside this exact run!
  if (!excludeRescanTool) {
    tools.push({
      name: 'rescan_workspace',
      label: '执行全盘重新扫描',
      description: '当且仅当用户明确要求「重新扫描电脑/某个盘」且本轮尚未扫描过时调用',
      executionMode: 'sequential',
      parameters: Type.Object({
        scope: Type.Union([Type.Literal('full_disk'), Type.Literal('roots')]),
        drives: Type.Optional(Type.Array(Type.String())),
      }),
      execute: async (_id, params: { scope: 'full_disk' | 'roots'; drives?: string[] }) => {
        if (params.scope === 'roots') {
          const res = await scanner.scanRoots();
          return {
            content: [{ type: 'text', text: JSON.stringify({ scope: 'roots', ...res }) }],
            details: { summary: `授权目录扫描完成：检查 ${res.scanned} 文件，更新 ${res.indexed} 项` },
          };
        }
        const drives =
          Array.isArray(params.drives) && params.drives.length > 0
            ? params.drives
            : scanner.listWindowsDrives().map((d) => d.path);
        const res = await scanner.fullDiskScan(drives);
        const top = db.listProjectCandidates(40);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                scope: 'full_disk',
                drives,
                scannedDirs: res.scannedDirs,
                candidateCount: res.candidateCount,
                topCandidates: top.map((c) => ({ name: c.name, kind: c.kind, path: c.path })),
              }),
            },
          ],
          details: { summary: `全盘扫描完成：检查 ${res.scannedDirs} 目录，发现 ${res.candidateCount} 个独立项目` },
        };
      },
    });
  }

  // Track active streaming parts per turn
  let roundThinkPart: Extract<AgentMessagePart, { type: 'thinking' }> | null = null;
  let roundTextPart: Extract<AgentMessagePart, { type: 'text' }> | null = null;
  let thinkStartMs = 0;
  let lastEmit = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCacheReadTokens = 0;
  let totalCacheWriteTokens = 0;
  let totalCacheMissTokens = 0;
  let lastContextTokens = 0;
  let finalAborted = false;
  let lastCompactedView: AgentMessage[] | null = null;
  let lastCompactedSourceLength = 0;
  let finalError: string | undefined;

  const effectiveContextWindow = Math.max(
    8000,
    Number(piModel.contextWindow) || Number(settings.contextWindowTokens) || 409600
  );
  const configuredThreshold = Math.max(0, Number(settings.compactThresholdTokens) || 0);
  const autoCompactThreshold =
    configuredThreshold > 0
      ? Math.min(configuredThreshold, Math.floor(effectiveContextWindow * 0.85))
      : 0;
  const keepRecentTokens = Math.min(
    20_000,
    Math.max(4_000, Math.floor(autoCompactThreshold * 0.1))
  );
  let compactionSummary = '';
  let summarizedUpTo = 0;
  let lastKeptStart = 0;

  // Pi checks the projected context before each model request. Doing the same
  // here means a single long run also compacts at the threshold, not only on
  // the next user prompt. Kept messages start at a user/assistant boundary so
  // tool calls/results never become orphaned.
  const transformContext = async (messages: AgentMessage[]): Promise<AgentMessage[]> => {
    if (!summarizeContext || autoCompactThreshold <= 0 || messages.length < 4) return messages;
    try {
      // After compaction the model no longer sees the full transcript. Measure
      // the summary plus retained tail, otherwise every later round looks over
      // budget and pays for another summary call.
      const contextTokens = compactionSummary
        ? estimatePiTextTokens(compactionSummary) +
          24 +
          estimatePiContextTokens(messages.slice(lastKeptStart))
        : estimatePiContextTokens(messages);
      const overThreshold = contextTokens >= autoCompactThreshold;
      if (!compactionSummary && !overThreshold) return messages;

      let cut = summarizedUpTo;
      if (overThreshold) {
        let accumulated = 0;
        cut = messages.length;
        for (let i = messages.length - 1; i >= summarizedUpTo; i--) {
          accumulated += estimatePiMessageTokens(messages[i]);
          if (accumulated >= keepRecentTokens) {
            cut = i;
            break;
          }
        }
        if (cut >= messages.length) cut = messages.length - 1;
        // A single long user turn may have no later user message to cut at.
        // Cutting at an assistant tool call is safe: its tool results follow
        // it in the kept tail. Never cut at a tool result itself.
        while (
          cut > summarizedUpTo &&
          !['user', 'assistant'].includes(String((messages[cut] as { role?: string })?.role ?? ''))
        ) {
          cut--;
        }
        if (cut < summarizedUpTo) cut = summarizedUpTo;
      }

      let summarizedNow = false;
      if (overThreshold && cut > summarizedUpTo) {
        const older = messages.slice(summarizedUpTo, cut);
        if (older.length > 0) {
          live.phaseLabel = `上下文约 ${Math.round(
            contextTokens / 1000
          )}k tokens，达到 ${Math.round(
            autoCompactThreshold / 1000
          )}k 阈值，正在压缩旧历史…`;
          emitProgress(live);
          const next = await summarizeContext(older, compactionSummary || undefined);
          if (next) {
            compactionSummary = next;
            summarizedUpTo = cut;
            summarizedNow = true;
          }
        }
      }

      if (!compactionSummary) return messages;
      let keepStart = lastKeptStart;
      // Only advance the kept boundary when the new summary actually succeeded.
      // On a failed second summary, keep the previous tail so the messages
      // between lastKeptStart and cut are never silently skipped.
      if (summarizedNow) keepStart = cut;
      while (
        keepStart < messages.length &&
        !['user', 'assistant'].includes(
          String((messages[keepStart] as { role?: string })?.role ?? '')
        )
      ) {
        keepStart++;
      }

      const summaryMessage: AgentMessage = {
        role: 'user',
        content: `[上下文压缩摘要 — 仅作历史检查点，不要重复]\n\n${compactionSummary}`,
        timestamp: Date.now(),
      };
      lastKeptStart = keepStart;
      lastCompactedView = [summaryMessage, ...messages.slice(keepStart)];
      lastCompactedSourceLength = messages.length;
      live.phaseLabel = '上下文已压缩，继续执行…';
      emitProgress(live);
      return lastCompactedView;
    } catch {
      return messages;
    }
  };

  const agent = new Agent({
    initialState: {
      systemPrompt,
      model: piModel,
      tools,
      messages: initialMessages,
    },
    sessionId,
    transformContext,
    toolExecution: 'parallel',
    maxRetryDelayMs: 15000,
    getApiKey: () => model.apiKey,
    streamFn: (m, ctx, opts) =>
      streamSimple(m, ctx, {
        ...opts,
        reasoning: toPiReasoning(db.getSettings().reasoningEffort),
        maxRetries: 3,
        timeoutMs: 600000,
        temperature: 0.3,
      }),
    beforeToolCall: async ({ toolCall, args }, signal) => {
      if (signal?.aborted) return { block: true, reason: '已手动停止生成' };
      if (currentRound > MAX_AGENT_ROUNDS) {
        return {
          block: true,
          reason: `已达到单次最大执行轮次（${MAX_AGENT_ROUNDS} 轮），请立刻汇总已有发现并给出最终回复。`,
        };
      }
      if (lastContextTokens > effectiveContextWindow * 0.92) {
        return {
          block: true,
          reason: `上下文已接近上限（约 ${lastContextTokens} / ${effectiveContextWindow} tokens），请停止调用工具并立即汇总结果。`,
        };
      }

      const rawArgs = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
      const currentMode = db.getSettings().agentPermissionMode || 'auto_safe';

      // Create/update visible tool card BEFORE pausing for approval so user sees live status
      let toolPart = toolPartMap.get(toolCall.id);
      if (!toolPart) {
        toolPart = {
          id: `tool_r${currentRound || 1}_${toolCall.id}`,
          type: 'tool',
          round: currentRound || 1,
          toolCallId: toolCall.id,
          name: toolCall.name,
          label: formatToolLabel(toolCall.name, rawArgs),
          args: rawArgs,
          status: 'running',
          summary: '准备执行…',
        };
        toolPartMap.set(toolCall.id, toolPart);
        live.parts.push(toolPart);
      }

      if (toolCall.name === 'run_command') {
        const command = String(rawArgs.command || '').trim();
        const cwd = typeof rawArgs.cwd === 'string' ? rawArgs.cwd : undefined;
        const reason = String(rawArgs.reason || '').trim();
        const isSafeReadOnly = isStrictlyReadOnlyCommand(command);
        const needsApproval =
          currentMode === 'ask' || (currentMode === 'auto_safe' && !isSafeReadOnly);
        if (needsApproval) {
          const scopeInfo = getCommandAllowScope(command);
          toolPart.status = 'waiting_approval';
          toolPart.summary = '等待用户批准…';
          emitProgress(live);

          const decision = await requestApproval({
            kind: 'command',
            title: isSafeReadOnly ? '请求执行只读命令' : '请求执行本机命令',
            reason:
              reason ||
              (isSafeReadOnly
                ? '当前为「请求批准」模式，执行任何本机命令前都需要你的确认。'
                : '该命令可能修改本机状态，批准后立即执行并把结果返回给 AI 继续分析。'),
            riskLevel: isSafeReadOnly ? 'low' : 'high',
            command,
            cwd,
            allowSessionScope: scopeInfo.scope,
            allowSessionLabel: scopeInfo.label,
          });
          if (decision === 'deny') {
            toolPart.status = 'rejected';
            toolPart.summary = '用户拒绝执行该命令';
            emitProgress(live);
            return { block: true, reason: '用户拒绝执行该命令，请尊重用户决定，不要重复提交相同命令。' };
          }
          toolPart.status = 'running';
          toolPart.summary = '已获批准，执行中…';
          emitProgress(live);
        }
      } else if (toolCall.name === 'edit_file') {
        const fp = path.resolve(String(rawArgs.file_path || ''));
        const preview = validateAndPreviewEdit(fp, String(rawArgs.old_string ?? ''), String(rawArgs.new_string ?? ''));
        if (!preview.ok) {
          return { block: true, reason: preview.error || '编辑校验失败' };
        }
        if (preview.diff) {
          pendingDiffMap.set(toolCall.id, preview.diff);
          toolPart.diff = preview.diff;
        }
        if (currentMode !== 'full_access') {
          toolPart.status = 'waiting_approval';
          toolPart.summary = '等待用户审核 Diff…';
          emitProgress(live);

          const decision = await requestApproval({
            kind: 'file_operation',
            title: `编辑文件 ${path.basename(fp)}`,
            reason: String(rawArgs.reason || '精准修改文件内容'),
            riskLevel: 'medium',
            diff: preview.diff,
            allowSessionScope: 'tool:edit_file',
            allowSessionLabel: '本会话始终允许编辑文件',
            fileOp: { kind: 'edit_file', sourcePath: fp },
          });
          if (decision === 'deny') {
            toolPart.status = 'rejected';
            toolPart.summary = '用户拒绝编辑该文件';
            emitProgress(live);
            return { block: true, reason: '用户拒绝了本次文件编辑，请尊重用户决定。' };
          }
          toolPart.status = 'running';
          toolPart.summary = '已获批准，正在写入…';
          emitProgress(live);
        }
      } else if (toolCall.name === 'write_file') {
        const fp = path.resolve(String(rawArgs.file_path || ''));
        const content = String(rawArgs.content ?? '');
        const existed = fs.existsSync(fp);
        const oldContent = existed ? fs.readFileSync(fp, 'utf8').slice(0, 4000) : '';
        const diff = buildUnifiedDiffSnippet(fp, oldContent, content.slice(0, 4000));
        pendingDiffMap.set(toolCall.id, diff);
        toolPart.diff = diff;

        if (currentMode !== 'full_access') {
          toolPart.status = 'waiting_approval';
          toolPart.summary = '等待用户批准写入…';
          emitProgress(live);

          const decision = await requestApproval({
            kind: 'file_operation',
            title: existed ? `覆写文件 ${path.basename(fp)}` : `新建文件 ${path.basename(fp)}`,
            reason: String(rawArgs.reason || '创建或写入文件'),
            riskLevel: existed ? 'high' : 'medium',
            diff,
            allowSessionScope: 'tool:write_file',
            allowSessionLabel: '本会话始终允许写入文件',
            fileOp: { kind: existed ? 'write_file' : 'create_file', sourcePath: fp },
          });
          if (decision === 'deny') {
            toolPart.status = 'rejected';
            toolPart.summary = '用户拒绝写入文件';
            emitProgress(live);
            return { block: true, reason: '用户拒绝了本次文件写入。' };
          }
          toolPart.status = 'running';
          toolPart.summary = '已获批准，正在写入…';
          emitProgress(live);
        }
      } else if (toolCall.name === 'file_manage') {
        const kind = String(rawArgs.kind || 'mkdir') as NonNullable<AgentProposal['fileOp']>['kind'];
        const src = path.resolve(String(rawArgs.source_path || ''));
        const dst =
          typeof rawArgs.target_path === 'string' && rawArgs.target_path
            ? path.resolve(rawArgs.target_path)
            : undefined;
        if (currentMode !== 'full_access') {
          toolPart.status = 'waiting_approval';
          toolPart.summary = '等待用户批准…';
          emitProgress(live);

          const decision = await requestApproval({
            kind: 'file_operation',
            title: `文件操作 (${kind}) · ${path.basename(src)}`,
            reason: String(rawArgs.reason || '执行本机文件管理操作'),
            riskLevel: kind === 'trash' || kind === 'move' ? 'high' : 'medium',
            allowSessionScope: `tool:file_manage:${kind}`,
            allowSessionLabel: `本会话始终允许 ${kind} 操作`,
            fileOp: { kind, sourcePath: src, targetPath: dst },
          });
          if (decision === 'deny') {
            toolPart.status = 'rejected';
            toolPart.summary = '用户拒绝文件操作';
            emitProgress(live);
            return { block: true, reason: '用户拒绝了该文件操作。' };
          }
          toolPart.status = 'running';
          toolPart.summary = '已获批准，执行中…';
          emitProgress(live);
        }
      }

      return undefined;
    },
  });

  onAgentCreated(agent);

  const unsub = agent.subscribe((ev: AgentEvent) => {
    if (ev.type === 'turn_start') {
      currentRound++;
      roundThinkPart = null;
      roundTextPart = null;
      live.currentRound = currentRound;
      live.phase = 'connecting';
      live.phaseLabel =
        currentRound === 1
          ? `正在连接模型 ${model.name}…`
          : `第 ${currentRound} 轮推理中（${model.name}）…`;
      emitProgress(live);
      return;
    }

    if (ev.type === 'message_update') {
      const ae = ev.assistantMessageEvent;
      if (ae.type === 'thinking_start') {
        thinkStartMs = Date.now();
        roundThinkPart = {
          id: `think_r${currentRound}_${Date.now()}_${ae.contentIndex}`,
          type: 'thinking',
          round: currentRound || 1,
          text: '',
          status: 'streaming',
        };
        live.parts.push(roundThinkPart);
        live.phase = 'thinking';
        live.phaseLabel = `第 ${currentRound} 轮深度思考中…`;
        emitProgress(live);
      } else if (ae.type === 'thinking_delta') {
        if (!roundThinkPart) {
          thinkStartMs = Date.now();
          roundThinkPart = {
            id: `think_r${currentRound}_${Date.now()}_${ae.contentIndex}`,
            type: 'thinking',
            round: currentRound || 1,
            text: '',
            status: 'streaming',
          };
          live.parts.push(roundThinkPart);
        }
        roundThinkPart.text += ae.delta;
        live.thinkingText = roundThinkPart.text;
        live.phase = 'thinking';
        live.phaseLabel = `第 ${currentRound} 轮深度思考中…（${roundThinkPart.text.length} 字）`;
        const now = Date.now();
        if (now - lastEmit > 85) {
          lastEmit = now;
          emitProgress(live);
        }
      } else if (ae.type === 'thinking_end') {
        if (roundThinkPart) {
          roundThinkPart.status = 'done';
          roundThinkPart.durationMs = Math.max(100, Date.now() - thinkStartMs);
          emitProgress(live);
        }
      } else if (ae.type === 'text_start') {
        if (roundThinkPart && roundThinkPart.status === 'streaming') {
          roundThinkPart.status = 'done';
          roundThinkPart.durationMs = Math.max(100, Date.now() - thinkStartMs);
        }
        roundTextPart = {
          id: `text_r${currentRound}_${Date.now()}_${ae.contentIndex}`,
          type: 'text',
          round: currentRound || 1,
          text: '',
        };
        live.parts.push(roundTextPart);
      } else if (ae.type === 'text_delta') {
        if (!roundTextPart) {
          roundTextPart = {
            id: `text_r${currentRound}_${Date.now()}_${ae.contentIndex}`,
            type: 'text',
            round: currentRound || 1,
            text: '',
          };
          live.parts.push(roundTextPart);
        }
        roundTextPart.text += ae.delta;
        live.streamText = roundTextPart.text;
        live.phase = 'streaming';
        live.phaseLabel = `AI 正在输出回答…（${roundTextPart.text.length} 字）`;
        const now = Date.now();
        if (now - lastEmit > 75) {
          lastEmit = now;
          emitProgress(live);
        }
      } else if (ae.type === 'text_end') {
        if (roundTextPart && ae.content) {
          roundTextPart.text = ae.content;
          live.streamText = ae.content;
        }
        emitProgress(live);
      }
      return;
    }

    if (ev.type === 'tool_execution_start') {
      toolStartMap.set(ev.toolCallId, Date.now());
      const argsObj = (ev.args && typeof ev.args === 'object' ? ev.args : {}) as Record<string, unknown>;
      let tp = toolPartMap.get(ev.toolCallId);
      if (!tp) {
        tp = {
          id: `tool_r${currentRound || 1}_${ev.toolCallId}`,
          type: 'tool',
          round: currentRound || 1,
          toolCallId: ev.toolCallId,
          name: ev.toolName,
          label: formatToolLabel(ev.toolName, argsObj),
          args: argsObj,
          status: 'running',
          summary: '正在执行…',
        };
        toolPartMap.set(ev.toolCallId, tp);
        live.parts.push(tp);
      } else {
        tp.status = 'running';
        tp.summary = '正在执行…';
      }
      live.phase = 'running_tools';
      live.phaseLabel = `正在执行：${tp.label}`;
      emitProgress(live);
      return;
    }

    if (ev.type === 'tool_execution_end') {
      const tp = toolPartMap.get(ev.toolCallId);
      const t0 = toolStartMap.get(ev.toolCallId) ?? Date.now();
      const details = (ev.result?.details ?? {}) as Partial<ToolDetails>;
      const contentArr = Array.isArray(ev.result?.content) ? ev.result.content : [];
      const textOut = contentArr
        .filter((c: { type?: string }) => c.type === 'text')
        .map((c: { text?: string }) => c.text ?? '')
        .join('\n');

      if (tp) {
        tp.durationMs = Date.now() - t0;
        if (tp.status !== 'rejected') {
          tp.status = ev.isError ? 'error' : 'done';
        }
        tp.summary = details.summary || (ev.isError ? textOut.slice(0, 120) : '执行完成');
        tp.output = textOut;
        if (details.diff) tp.diff = details.diff;
      }
      toolTraces.push({
        tool: ev.toolName,
        args: tp?.args ?? {},
        summary: details.summary || (ev.isError ? '执行失败' : '执行完成'),
      });
      emitProgress(live);
      return;
    }

    if (ev.type === 'turn_end') {
      const msg = ev.message as AssistantMessage;
      if (msg?.role === 'assistant') {
        if (msg.usage) {
          const miss = msg.usage.input || 0;
          const cacheRead = msg.usage.cacheRead || 0;
          const cacheWrite = msg.usage.cacheWrite || 0;
          totalCacheMissTokens += miss;
          totalCacheReadTokens += cacheRead;
          totalCacheWriteTokens += cacheWrite;
          totalPromptTokens += miss + cacheRead + cacheWrite;
          totalCompletionTokens += msg.usage.output || 0;
          lastContextTokens =
            msg.usage.totalTokens || miss + cacheRead + cacheWrite + (msg.usage.output || 0);
          live.usage = {
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            totalTokens: totalPromptTokens + totalCompletionTokens,
            durationMs: Date.now() - live.startedAt,
            rounds: currentRound,
            modelId: model.modelId,
            modelName: model.name,
            cacheReadTokens: totalCacheReadTokens,
            cacheMissTokens: totalCacheMissTokens,
            cacheWriteTokens: totalCacheWriteTokens,
            cacheHitRate: totalPromptTokens > 0 ? totalCacheReadTokens / totalPromptTokens : 0,
          };
        }
        if (msg.stopReason === 'aborted') finalAborted = true;
        if (msg.stopReason === 'error' && msg.errorMessage) finalError = msg.errorMessage;
      }
      emitProgress(live);
    }
  });

  // Build multimodal prompt (text + images + uploaded document excerpts)
  const textSections: string[] = [userPromptText];
  const images: ImageContent[] = [];
  if (attachments && attachments.length > 0) {
    for (const att of attachments) {
      if (att.kind === 'image' && att.dataUrl) {
        const m = att.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (m) {
          images.push({ type: 'image', mimeType: m[1], data: m[2] });
          textSections.push(`[已附带图片：${att.name}${att.filePath ? ` (${att.filePath})` : ''}]`);
        }
      } else {
        const safeText = redactSecrets(att.extractedText || '').slice(0, 22000);
        textSections.push(
          `\n--- 用户上传的文件：${att.name}${att.filePath ? ` (${att.filePath})` : ''} ---\n${
            safeText || '（未能提取文本，可能为二进制文件）'
          }\n--- 文件结束 ---`
        );
      }
    }
  }

  try {
    const combinedPrompt = textSections.join('\n');
    const content: string | (TextContent | ImageContent)[] =
      images.length > 0
        ? [{ type: 'text', text: combinedPrompt }, ...images]
        : combinedPrompt;

    await agent.prompt({
      role: 'user',
      content,
      timestamp: Date.now(),
    });
  } finally {
    unsub();
  }

  const finalUsage: AgentTurnUsage = {
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    totalTokens: totalPromptTokens + totalCompletionTokens,
    durationMs: Date.now() - live.startedAt,
    rounds: Math.max(1, currentRound),
    modelId: model.modelId,
    modelName: model.name,
    cacheReadTokens: totalCacheReadTokens,
    cacheMissTokens: totalCacheMissTokens,
    cacheWriteTokens: totalCacheWriteTokens,
    cacheHitRate: totalPromptTokens > 0 ? totalCacheReadTokens / totalPromptTokens : 0,
  };
  if (finalUsage.totalTokens > 0) {
    db.recordTokenUsage(sessionId, finalUsage);
  }

  const transcriptForPersistence = lastCompactedView
    ? [...lastCompactedView, ...agent.state.messages.slice(lastCompactedSourceLength)]
    : agent.state.messages;

  return {
    transcript: transcriptForPersistence,
    usage: finalUsage,
    aborted: finalAborted,
    errorMessage: finalError || agent.state.errorMessage,
  };
}
