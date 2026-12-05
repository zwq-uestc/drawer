import fs from 'node:fs';
import path from 'node:path';
import type { Agent } from '@mariozechner/pi-agent-core';
import { shell } from 'electron';
import type {
  AIModelConfig,
  AgentLiveState,
  AgentMessagePart,
  AgentPendingApproval,
  AgentProposal,
  AgentToolTrace,
  AgentTurnUsage,
  AppSettings,
  ApprovalDecision,
  ChatAttachment,
  ChatMessage,
  DiscoverySuggestion,
  FullDiskAnalysisResult,
  HybridSearchResult,
  ProjectCandidate,
  WorkDrawer,
} from '../../shared/types';
import { type DrawerDatabase, formatIsoDate, formatMonthLabel } from '../db/database';
import { runPowerShellUtf8 } from './agentTools';
import { checkBroadArchiveFolder, classifyUnarchivedNoise, groupUnarchivedFiles } from './archiveTriage';
import { extractFileText, redactSecrets } from './extractor';
import { buildPiModel, MAX_AGENT_ROUNDS, runPiAgentTurn } from './piAgent';
import type { HybridSearchService } from './search';
import type { WorkspaceScanner } from './scanner';
import type { WorkDiscoveryService } from './discovery';

const MAX_TOKENS_LIMIT = 409600;

type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | OpenAIContentPart[] | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_command',
      description:
        '在用户 Windows 电脑上执行 PowerShell 命令（UTF-8 输出无乱码）。只读查询在「帮我批准」模式下自动放行；写操作/脚本运行会自动弹出底部批准栏由用户确认（完全访问模式下直接执行）。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的完整 PowerShell 命令' },
          cwd: { type: 'string', description: '可选工作目录路径' },
          reason: { type: 'string', description: '简述执行目的（如触发审批会展示给用户）' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description:
        '读取本机文件内容。代码/文本文件支持 start_line 和 end_line 分段带行号精准阅读；同时支持解析 Word(.docx)/Excel(.xlsx)/PPT(.pptx)/PDF。自动拦截密钥文件。',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: '文件完整路径' },
          start_line: { type: 'number', description: '可选起始行号（从 1 开始）' },
          end_line: { type: 'number', description: '可选结束行号（默认读取 250 行）' },
        },
        required: ['file_path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        '精准局部编辑本机文本/代码文件（查找 old_string 替换为 new_string），会自动生成红绿 Diff 预览，由用户批准后写入。修改前请先用 read_file 确认上下文。',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: '要修改的文件完整路径' },
          old_string: { type: 'string', description: '文件中原封不动的旧文本片段（需包含足够上下文以确保唯一匹配）' },
          new_string: { type: 'string', description: '替换后的新文本片段' },
          replace_all: { type: 'boolean', description: '是否替换全部匹配项，默认 false' },
          reason: { type: 'string', description: '修改说明' },
        },
        required: ['file_path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '新建文件或完整覆写文本文件内容（带 Diff 预览与权限审批）。',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: '目标文件完整路径' },
          content: { type: 'string', description: '完整文件内容' },
          reason: { type: 'string', description: '创建或写入说明' },
        },
        required: ['file_path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_manage',
      description: '对本机文件/目录执行管理操作（新建目录 mkdir、重命名 rename、移动 move、复制 copy、安全移入回收站 trash）。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['mkdir', 'rename', 'move', 'copy', 'trash'] },
          source_path: { type: 'string', description: '源路径或要创建的目录路径' },
          target_path: { type: 'string', description: 'rename/move/copy 时的目标路径' },
          reason: { type: 'string', description: '操作说明与影响提示' },
        },
        required: ['kind', 'source_path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'inspect_directory',
      description: '以 UTF-8 只读方式查看本机某个真实目录内的文件和子目录列表（含类型与大小）',
      parameters: {
        type: 'object',
        properties: {
          dir_path: { type: 'string', description: '目录完整路径，如 D:\\Projects' },
          limit: { type: 'number', description: '最多返回条数，默认 80' },
        },
        required: ['dir_path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'glob_files',
      description: '按文件名通配符（如 *.tsx、**/*.pdf、*报价*）递归快速查找指定目录下的文件，自动跳过 node_modules 和 .git',
      parameters: {
        type: 'object',
        properties: {
          dir_path: { type: 'string', description: '起始搜索目录' },
          pattern: { type: 'string', description: '通配符模式，例如 *.md 或 *合同*' },
          limit: { type: 'number', description: '最多返回数量，默认 60' },
        },
        required: ['dir_path', 'pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_search',
      description: '在指定目录或文件内高速搜索文本/正则表达式内容，返回精确的「文件路径:行号: 匹配行」，适合查代码符号、配置项或文档内容',
      parameters: {
        type: 'object',
        properties: {
          dir_path: { type: 'string', description: '搜索目录或单个文件路径' },
          query: { type: 'string', description: '搜索关键词或正则表达式' },
          is_regex: { type: 'boolean', description: '是否按正则表达式匹配，默认 false' },
          file_pattern: { type: 'string', description: '可选文件名过滤，如 *.ts 或 *.md' },
          limit: { type: 'number', description: '最多返回命中行数，默认 40' },
        },
        required: ['dir_path', 'query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '联网搜索互联网信息（返回网页标题、链接和摘要），适合查技术文档、开源项目、最新资料或核对外部信息',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          limit: { type: 'number', description: '返回结果数，默认 6' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: '抓取并提取指定网页 URL 的正文文本内容（自动清理 HTML 标签与脚本）',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整的 http:// 或 https:// 网址' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'todo_write',
      description: '维护并实时更新当前复杂任务的步骤清单（Todo），让用户清晰看到进度',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                content: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
              },
              required: ['id', 'content', 'status'],
            },
          },
        },
        required: ['items'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description: '将用户明确表达的长期工作习惯、目录偏好或规则保存到跨会话长期记忆中（后续所有新对话自动生效）',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '简洁明确的长期记忆内容（如：用户主要代码项目存放在 E:\\Projects）' },
          category: { type: 'string', description: '分类，如 偏好 / 目录习惯 / 工作规范' },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_drawers',
      description: '列出本机所有已建立的虚拟工作抽屉（名称、分类、日期、简介、关联项数）',
      parameters: {
        type: 'object',
        properties: {
          category: { type: 'string', description: '可选分类过滤' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_drawer_detail',
      description: '查看某个工作抽屉的详细关联文件与路径',
      parameters: {
        type: 'object',
        properties: {
          drawer_id: { type: 'number', description: '抽屉 ID' },
        },
        required: ['drawer_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: '使用 Drawer 本地混合搜索引擎（文件名、路径、FTS5 全文与向量语义）检索本机已索引文件',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词或自然语言描述' },
          limit: { type: 'number', description: '返回条数，默认 12' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_project_candidates',
      description: '读取全盘扫描发现的独立项目文件夹清单，支持按盘符或类型筛选',
      parameters: {
        type: 'object',
        properties: {
          drive: { type: 'string', description: '可选盘符过滤，例如 C: 或 D: 或 E:' },
          kind: { type: 'string', enum: ['code_project', 'doc_folder', 'design_folder'] },
          limit: { type: 'number', description: '返回条数，默认 80，最大 300' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rescan_workspace',
      description: '真正执行本机重新扫描！当用户要求「重新扫描」「扫一下电脑/某个盘」时调用',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['full_disk', 'roots'] },
          drives: { type: 'array', items: { type: 'string' } },
        },
        required: ['scope'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_drawer_action',
      description: '生成一张虚拟抽屉整理建议卡片（不移动原文件），用户点击确认后创建或更新抽屉',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['create_drawer', 'add_items', 'update_drawer'] },
          title: { type: 'string' },
          reason: { type: 'string' },
          drawer_id: { type: 'number' },
          drawer_name: { type: 'string' },
          category: { type: 'string' },
          description: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                filePath: { type: 'string' },
                displayName: { type: 'string' },
                itemType: { type: 'string', enum: ['file', 'folder'] },
                role: { type: 'string' },
              },
              required: ['filePath'],
            },
          },
        },
        required: ['action', 'title', 'reason'],
      },
    },
  },
];

function sanitizeSnippetForCloud(text: string, settings: AppSettings): string {
  if (settings.privacyMode === 'metadata_only') return '[隐私模式：仅发送文件名与路径元数据]';
  const maxLen =
    settings.privacyMode === 'full_excerpt'
      ? Math.max(settings.maxSnippetChars, 3200)
      : settings.maxSnippetChars;
  return redactSecrets(text).slice(0, maxLen);
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

function isAnthropicNative(model: AIModelConfig): boolean {
  return model.provider === 'claude' && /anthropic\.com/i.test(model.baseUrl);
}

function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  // DeepSeek/OpenAI tokenizers spend ~1 token per CJK char and ~4 chars per
  // token for Latin text. A flat chars/3 ratio badly underestimates Chinese
  // context, so count CJK separately.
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
  const other = Math.max(0, text.length - cjk);
  return Math.max(1, Math.ceil(cjk + other / 4));
}

function estimateChatMessageTokens(m: ChatMessage): number {
  let tokens = estimateTokens(m.content) + estimateTokens(m.thinkingText ?? '');
  for (const p of m.parts ?? []) {
    if (p.type === 'text') tokens += estimateTokens(p.text);
    else if (p.type === 'thinking') tokens += estimateTokens(p.text);
    else if (p.type === 'tool') {
      tokens +=
        estimateTokens(p.name) +
        estimateTokens(JSON.stringify(p.args ?? {})) +
        estimateTokens(p.output ?? '') +
        estimateTokens(p.summary);
    }
  }
  for (const a of m.attachments ?? []) {
    tokens += estimateTokens(a.extractedText ?? '');
  }
  return tokens + 12;
}

function serializeChatMessagesForSummary(msgs: ChatMessage[]): string {
  const lines: string[] = [];
  for (const m of msgs) {
    if (m.role === 'user') {
      const att = (m.attachments ?? [])
        .map((a) => `[附件：${a.name}${a.filePath ? ` @ ${a.filePath}` : ''}]`)
        .join(' ');
      lines.push(`【用户】${m.content.slice(0, 8000)}${att ? `\n${att}` : ''}`);
      continue;
    }
    const toolLines = (m.parts ?? [])
      .filter((p): p is Extract<AgentMessagePart, { type: 'tool' }> => p.type === 'tool')
      .map((t) => {
        const args = JSON.stringify(t.args ?? {}).slice(0, 500);
        const out = (t.output || t.summary || '').slice(0, 2500);
        return `  - 工具 ${t.name}(${args}) => ${out}`;
      })
      .join('\n');
    const paths = (m.referencedPaths ?? []).slice(0, 40).join('\n  - ');
    lines.push(
      `【助手】${m.content.slice(0, 6000)}${toolLines ? `\n${toolLines}` : ''}${
        paths ? `\n  - 关键路径：\n  - ${paths}` : ''
      }`
    );
  }
  return lines.join('\n\n');
}

function agentContentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== 'object') continue;
    const b = raw as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b.type === 'thinking' && typeof b.thinking === 'string') parts.push(b.thinking);
    else if (b.type === 'toolCall') {
      parts.push(`[工具调用 ${String(b.name)}(${JSON.stringify(b.arguments ?? {})})]`);
    }
  }
  return parts.join('\n');
}

function serializeAgentMessagesForSummary(messages: unknown[]): string {
  const lines: string[] = [];
  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as Record<string, unknown>;
    const role = String(m.role ?? '');
    if (role === 'user') {
      lines.push(`【用户】${agentContentToText(m.content).slice(0, 8000)}`);
    } else if (role === 'assistant') {
      lines.push(`【助手】${agentContentToText(m.content).slice(0, 6000)}`);
    } else if (role === 'toolResult') {
      lines.push(
        `【工具结果 ${String(m.toolName ?? '')}】${agentContentToText(m.content).slice(0, 6000)}`
      );
    } else {
      const text = agentContentToText(m.content);
      if (text) lines.push(`【${role || '消息'}】${text.slice(0, 4000)}`);
    }
  }
  return lines.join('\n\n');
}

const COMPACTION_INSTRUCTIONS = `上面的消息是一段需要压缩的对话（<conversation> 标签内）。请生成一份结构化检查点摘要，供另一个 LLM 继续工作。

必须严格使用以下格式：

## 目标
[用户想完成什么？若涉及多个任务可分别列出。]

## 约束与偏好
- [用户明确提出的约束、偏好或要求]
- [若没有，写“（无）”]

## 进展
### 已完成
- [x] [已完成的任务/修改]

### 进行中
- [ ] [当前工作]

### 受阻
- [阻碍进展的问题，若有]

## 关键决策
- **[决策]**：[简要理由]

## 下一步
1. [按顺序列出接下来应该做什么]

## 关键上下文
- [继续工作所需的数据、示例或引用]
- [若没有，写“（无）”]

保持每个部分简洁。必须原样保留文件路径、函数名、命令和错误信息。只总结上面明确出现的信息，不要推断或重造后续消息。`;

const COMPACTION_UPDATE_INSTRUCTIONS = `上面的 <conversation> 是需要合并进 <previous-summary> 的新消息。
请更新已有结构化摘要：
- 保留已有摘要中的全部重要信息
- 加入新出现的进展、决策和上下文
- 已完成的事项移动到“已完成”，更新“下一步”
- 原样保留文件路径、函数名、命令和错误信息
- 不再相关的内容可以移除

输出格式与已有摘要完全一致（目标 / 约束与偏好 / 进展 / 关键决策 / 下一步 / 关键上下文），只输出更新后的摘要。`;

function estimateMessagesTokens(messages: OpenAIMessage[]): number {
  let total = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') total += estimateTokens(m.content);
    else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type === 'text') total += estimateTokens(p.text);
        else total += 600;
      }
    }
    if (m.tool_calls) total += estimateTokens(JSON.stringify(m.tool_calls));
  }
  return total;
}

function friendlyApiError(errMsg: string): string {
  if (/已取消请求|已手动停止/i.test(errMsg)) return '已手动停止本次 AI 生成。';
  if (/image_url|vision|multimodal|does not support image/i.test(errMsg)) {
    return '当前配置的模型不支持直接识图（多模态视觉），请切换支持读图的模型（如 GPT-4o / Gemini / Claude / Qwen-VL）。';
  }
  if (/timeout|TimeoutError|timed out/i.test(errMsg)) {
    return `模型响应耗时过长触发超时（${errMsg.slice(0, 120)}），请稍后重试。`;
  }
  if (/HTTP 429|cache_only_cold|rate.?limit|overloaded|Service Unavailable/i.test(errMsg)) {
    return `模型服务商当前繁忙或触发限流（${errMsg.slice(0, 120)}）。系统已自动重试 3 次，请稍后再试或切换更稳定的模型。`;
  }
  if (/HTTP 401|HTTP 403|invalid_api_key|Unauthorized/i.test(errMsg)) {
    return `API Key 验证失败（${errMsg.slice(0, 120)}），请检查密钥与 Base URL。`;
  }
  if (/HTTP 404|model_not_found/i.test(errMsg)) {
    return `未找到指定模型或接口地址不正确（${errMsg.slice(0, 120)}），请检查 Model ID 与 Base URL。`;
  }
  if (/ECONNREFUSED|fetch failed/i.test(errMsg)) {
    return `无法连接接口服务（${errMsg.slice(0, 120)}），请检查网络或本机 Ollama 是否已启动。`;
  }
  return errMsg.slice(0, 220);
}

export class AIService {
  private activeRuns = new Map<string, AgentLiveState>();
  private abortControllers = new Map<string, AbortController>();
  private activePiAgents = new Map<string, Agent>();
  private progressListeners = new Set<(state: AgentLiveState) => void>();
  private sessionAllowScopes = new Map<string, Set<string>>();
  private pendingApprovals = new Map<
    string,
    { sessionId: string; approvalId: string; resolve: (decision: ApprovalDecision) => void }
  >();

  constructor(
    private db: DrawerDatabase,
    private searchService: HybridSearchService,
    private discoveryService: WorkDiscoveryService,
    private scanner: WorkspaceScanner
  ) {}

  public onAgentProgress(listener: (state: AgentLiveState) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private emitProgress(state: AgentLiveState): void {
    const snapshot: AgentLiveState = {
      ...state,
      // Keep live IPC frames lightweight by capping tool output previews (full output is saved to SQLite on completion)
      parts: state.parts.map((p) =>
        p.type === 'tool' && p.output && p.output.length > 1800
          ? { ...p, output: `${p.output.slice(0, 1800)}\n...[实时预览已折叠，完成后可展开完整 ${p.output.length} 字符]` }
          : { ...p }
      ),
      todos: state.todos.map((t) => ({ ...t })),
      steps: state.steps.map((s) => ({ ...s })),
      usage: state.usage ? { ...state.usage } : undefined,
      pendingApproval: state.pendingApproval ? { ...state.pendingApproval } : undefined,
    };
    this.activeRuns.set(state.sessionId, snapshot);
    for (const listener of this.progressListeners) {
      try {
        listener(snapshot);
      } catch {
        // ignore
      }
    }
  }

  public getActiveRuns(): AgentLiveState[] {
    return Array.from(this.activeRuns.values()).filter((r) => r.status === 'running');
  }

  public resolveApproval(
    sessionId: string,
    approvalId: string,
    decision: ApprovalDecision
  ): boolean {
    const key = `${sessionId}:${approvalId}`;
    const entry = this.pendingApprovals.get(key);
    if (!entry) return false;
    this.pendingApprovals.delete(key);
    entry.resolve(decision);
    return true;
  }

  private isSessionScopeAllowed(sessionId: string, scope?: string): boolean {
    if (!scope) return false;
    return this.sessionAllowScopes.get(sessionId)?.has(scope) ?? false;
  }

  private grantSessionScope(sessionId: string, scope?: string): void {
    if (!scope) return;
    let set = this.sessionAllowScopes.get(sessionId);
    if (!set) {
      set = new Set<string>();
      this.sessionAllowScopes.set(sessionId, set);
    }
    set.add(scope);
  }

  private async requestLiveApproval(
    sessionId: string,
    live: AgentLiveState,
    controller: AbortController,
    req: Omit<AgentPendingApproval, 'approvalId' | 'sessionId'>
  ): Promise<ApprovalDecision> {
    if (controller.signal.aborted) return 'deny';
    if (this.isSessionScopeAllowed(sessionId, req.allowSessionScope)) {
      return 'allow_session';
    }
    const approvalId = `apr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const key = `${sessionId}:${approvalId}`;

    live.phase = 'waiting_approval';
    live.phaseLabel = `等待你的批准：${req.title}`;
    live.pendingApproval = { approvalId, sessionId, ...req };
    this.emitProgress(live);

    return new Promise<ApprovalDecision>((resolve) => {
      const cleanup = () => {
        this.pendingApprovals.delete(key);
        controller.signal.removeEventListener('abort', onAbort);
        live.pendingApproval = undefined;
        if (!controller.signal.aborted && live.status === 'running') {
          live.phase = 'running_tools';
          live.phaseLabel = '已收到你的决定，继续执行…';
          this.emitProgress(live);
        }
      };

      const finish = (decision: ApprovalDecision) => {
        if (decision === 'allow_session' && req.allowSessionScope) {
          this.grantSessionScope(sessionId, req.allowSessionScope);
        }
        cleanup();
        resolve(decision);
      };

      const onAbort = () => finish('deny');
      controller.signal.addEventListener('abort', onAbort, { once: true });
      this.pendingApprovals.set(key, { sessionId, approvalId, resolve: finish });
    });
  }

  public cancelRun(sessionId: string): void {
    for (const [key, pending] of Array.from(this.pendingApprovals.entries())) {
      if (pending.sessionId === sessionId) {
        this.pendingApprovals.delete(key);
        pending.resolve('deny');
      }
    }
    const piAgent = this.activePiAgents.get(sessionId);
    if (piAgent) {
      try {
        piAgent.abort();
      } catch {
        // ignore
      }
      this.activePiAgents.delete(sessionId);
    }
    const ctrl = this.abortControllers.get(sessionId);
    if (ctrl) {
      ctrl.abort();
      this.abortControllers.delete(sessionId);
    }
    const existing = this.activeRuns.get(sessionId);
    if (existing && existing.status === 'running') {
      existing.status = 'cancelled';
      existing.phase = 'cancelled';
      existing.phaseLabel = '已停止生成';
      existing.pendingApproval = undefined;
      this.emitProgress(existing);
    }
  }

  private buildHeaders(model: AIModelConfig): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (isAnthropicNative(model)) {
      if (model.apiKey) headers['x-api-key'] = model.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (model.apiKey) {
      headers['Authorization'] = `Bearer ${model.apiKey}`;
    }
    return headers;
  }

  public async testConnection(
    partial: Partial<AIModelConfig>
  ): Promise<{ ok: boolean; message: string; models?: string[] }> {
    const baseUrl = normalizeBaseUrl(partial.baseUrl || '');
    const modelId = (partial.modelId || '').trim();
    const provider = partial.provider || 'openai';
    const apiKey = (partial.apiKey || '').trim();

    if (!baseUrl) return { ok: false, message: '请填写 Base URL' };
    if (!modelId) return { ok: false, message: '请填写 Model ID' };

    const tempModel: AIModelConfig = {
      id: 0,
      name: partial.name || 'Test',
      provider,
      baseUrl,
      apiKey,
      modelId,
      embeddingModel: partial.embeddingModel || '',
      isActive: false,
      createdAt: '',
    };

    try {
      let discoveredModels: string[] | undefined;
      if (!isAnthropicNative(tempModel)) {
        try {
          const mRes = await fetch(`${baseUrl}/models`, {
            method: 'GET',
            headers: this.buildHeaders(tempModel),
            signal: AbortSignal.timeout(8000),
          });
          if (mRes.ok) {
            const mJson = (await mRes.json()) as { data?: Array<{ id?: string }> };
            if (Array.isArray(mJson.data)) {
              discoveredModels = mJson.data
                .map((m) => String(m.id || ''))
                .filter(Boolean)
                .slice(0, 30);
            }
          }
        } catch {
          // ignore
        }
      }

      const reply = await this.chatComplete(
        tempModel,
        [{ role: 'user', content: '请只回复 OK' }],
        { maxTokens: MAX_TOKENS_LIMIT, temperature: 0, retries: 2 }
      );

      return {
        ok: true,
        message: `连接成功！模型响应：${(reply.content || 'OK').slice(0, 60)}`,
        models: discoveredModels,
      };
    } catch (err) {
      return {
        ok: false,
        message: `连接失败：${friendlyApiError(err instanceof Error ? err.message : String(err))}`,
      };
    }
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    opts?: {
      maxRetries?: number;
      timeoutMs?: number;
      signal?: AbortSignal;
      onRetry?: (attempt: number, status: number, delayMs: number) => void;
    }
  ): Promise<Response> {
    const maxRetries = opts?.maxRetries ?? 3;
    const timeoutMs = opts?.timeoutMs ?? 600000;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (opts?.signal?.aborted) throw new Error('已取消请求');

      const combinedSignal = opts?.signal
        ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);

      try {
        const res = await fetch(url, { ...init, signal: combinedSignal });
        if ([429, 500, 502, 503, 504].includes(res.status) && attempt < maxRetries) {
          const retryAfter = Number(res.headers.get('retry-after') || '0');
          const delayMs =
            retryAfter > 0 && retryAfter <= 10
              ? retryAfter * 1000
              : [1200, 2600, 4800][attempt] ?? 3000;
          opts?.onRetry?.(attempt + 1, res.status, delayMs);
          await sleep(delayMs);
          continue;
        }
        return res;
      } catch (err) {
        if (opts?.signal?.aborted) throw new Error('已取消请求');
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxRetries) {
          const delayMs = [1200, 2400, 4200][attempt] ?? 2500;
          opts?.onRetry?.(attempt + 1, 0, delayMs);
          await sleep(delayMs);
          continue;
        }
      }
    }

    throw lastError ?? new Error('Network request failed');
  }

  private async chatComplete(
    model: AIModelConfig,
    messages: OpenAIMessage[],
    opts?: {
      tools?: typeof AGENT_TOOLS;
      maxTokens?: number;
      temperature?: number;
      retries?: number;
      signal?: AbortSignal;
      stream?: boolean;
      onRetry?: (attempt: number, status: number, delayMs: number) => void;
      onThinkingDelta?: (delta: string, full: string) => void;
      onContentDelta?: (delta: string, full: string) => void;
    }
  ): Promise<{
    content: string;
    reasoning?: string;
    toolCalls: Array<{ id: string; name: string; arguments: string }>;
    usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  }> {
    const baseUrl = normalizeBaseUrl(model.baseUrl);
    const retries = opts?.retries ?? 3;
    const requestedMaxTokens = opts?.maxTokens ?? MAX_TOKENS_LIMIT;

    if (isAnthropicNative(model)) {
      const systemMsg = messages.find((m) => m.role === 'system');
      const systemText = typeof systemMsg?.content === 'string' ? systemMsg.content : '';
      const nonSystem = messages
        .filter((m) => m.role !== 'system' && m.role !== 'tool')
        .map((m) => {
          if (Array.isArray(m.content)) {
            const blocks = m.content.map((part) => {
              if (part.type === 'text') return { type: 'text', text: part.text };
              const dm = part.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
              if (dm) {
                return { type: 'image', source: { type: 'base64', media_type: dm[1], data: dm[2] } };
              }
              return { type: 'text', text: '[图片]' };
            });
            return { role: m.role === 'assistant' ? 'assistant' : 'user', content: blocks };
          }
          return { role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') };
        });

      const res = await this.fetchWithRetry(
        `${baseUrl}/messages`,
        {
          method: 'POST',
          headers: this.buildHeaders(model),
          body: JSON.stringify({
            model: model.modelId,
            max_tokens: Math.min(requestedMaxTokens, 64000),
            system: systemText || undefined,
            messages: nonSystem,
          }),
        },
        { maxRetries: retries, signal: opts?.signal, onRetry: opts?.onRetry }
      );

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = (data.content ?? [])
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('\n');
      const cleaned = stripThinkTags(text);
      if (cleaned) opts?.onContentDelta?.(cleaned, cleaned);
      const pTok = data.usage?.input_tokens ?? estimateMessagesTokens(messages);
      const cTok = data.usage?.output_tokens ?? estimateTokens(cleaned);
      return {
        content: cleaned,
        toolCalls: [],
        usage: { promptTokens: pTok, completionTokens: cTok, totalTokens: pTok + cTok },
      };
    }

    const useStream = Boolean(opts?.stream);
    const sendOpenAIRequest = async (
      maxTokensValue?: number,
      includeTools = true,
      includeStreamUsage = useStream
    ): Promise<Response> => {
      const body: Record<string, unknown> = {
        model: model.modelId,
        messages,
        temperature: opts?.temperature ?? 0.3,
        stream: useStream,
      };
      if (useStream && includeStreamUsage) {
        body.stream_options = { include_usage: true };
      }
      if (maxTokensValue !== undefined) {
        body.max_tokens = maxTokensValue;
      }
      if (includeTools && opts?.tools && opts.tools.length > 0) {
        body.tools = opts.tools;
        body.tool_choice = 'auto';
      }

      return this.fetchWithRetry(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: this.buildHeaders(model),
          body: JSON.stringify(body),
        },
        { maxRetries: retries, signal: opts?.signal, onRetry: opts?.onRetry }
      );
    };

    let res = await sendOpenAIRequest(requestedMaxTokens, true, useStream);

    if (res.status === 400) {
      const errBody = await res.text();
      if (/stream_options/i.test(errBody)) {
        res = await sendOpenAIRequest(requestedMaxTokens, true, false);
      } else if (/max_tokens|max_completion_tokens|context_length|range/i.test(errBody)) {
        res = await sendOpenAIRequest(undefined, true, false);
      } else if (/tools|tool_choice|function/i.test(errBody) && opts?.tools) {
        res = await sendOpenAIRequest(requestedMaxTokens, false, false);
      } else {
        throw new Error(`HTTP 400: ${errBody.slice(0, 300)}`);
      }
    }

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }

    const contentType = res.headers.get('content-type') || '';

    if (useStream && res.body && contentType.includes('text/event-stream')) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let reasoningAcc = '';
      let contentAcc = '';
      let insideInlineThink = false;
      let usageObj: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
      const tcMap = new Map<number, { id: string; name: string; arguments: string }>();

      while (true) {
        if (opts?.signal?.aborted) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          throw new Error('已取消请求');
        }

        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          try {
            const chunk = JSON.parse(payload) as {
              usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
              choices?: Array<{
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  reasoning?: string | null;
                  tool_calls?: Array<{
                    index?: number;
                    id?: string;
                    function?: { name?: string; arguments?: string };
                  }>;
                };
              }>;
            };

            if (chunk.usage && (chunk.usage.total_tokens || chunk.usage.prompt_tokens)) {
              const pt = chunk.usage.prompt_tokens ?? 0;
              const ct = chunk.usage.completion_tokens ?? 0;
              usageObj = { promptTokens: pt, completionTokens: ct, totalTokens: chunk.usage.total_tokens ?? pt + ct };
            }

            const delta = chunk.choices?.[0]?.delta;
            if (!delta) continue;

            const rDelta = delta.reasoning_content ?? delta.reasoning ?? '';
            if (rDelta) {
              reasoningAcc += rDelta;
              opts?.onThinkingDelta?.(rDelta, reasoningAcc);
            }

            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                const prev = tcMap.get(idx) ?? { id: `call_${idx}_${Date.now()}`, name: '', arguments: '' };
                if (tc.id) prev.id = tc.id;
                if (tc.function?.name) prev.name += tc.function.name;
                if (tc.function?.arguments) prev.arguments += tc.function.arguments;
                tcMap.set(idx, prev);
              }
            }

            const cDelta = delta.content ?? '';
            if (cDelta) {
              if (cDelta.includes('<think>')) insideInlineThink = true;
              if (insideInlineThink) {
                const cleanedR = cDelta.replace(/<\/?think>/gi, '');
                if (cleanedR) {
                  reasoningAcc += cleanedR;
                  opts?.onThinkingDelta?.(cleanedR, reasoningAcc);
                }
                if (cDelta.includes('</think>')) insideInlineThink = false;
              } else {
                contentAcc += cDelta;
                opts?.onContentDelta?.(cDelta, contentAcc);
              }
            }
          } catch {
            // ignore keepalive frames
          }
        }
      }

      const toolCalls = Array.from(tcMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, v]) => v)
        .filter((v) => Boolean(v.name));

      const finalContent = stripThinkTags(contentAcc);
      const fallbackPrompt = estimateMessagesTokens(messages);
      const fallbackComp = estimateTokens(finalContent + reasoningAcc + JSON.stringify(toolCalls));
      return {
        content: finalContent || (toolCalls.length === 0 && reasoningAcc ? reasoningAcc.slice(-2000) : ''),
        reasoning: reasoningAcc.trim() || undefined,
        toolCalls,
        usage: usageObj ?? {
          promptTokens: fallbackPrompt,
          completionTokens: fallbackComp,
          totalTokens: fallbackPrompt + fallbackComp,
        },
      };
    }

    // Non-streaming JSON response
    const data = (await res.json()) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
    };

    const msg = data.choices?.[0]?.message;
    const rawContent = stripThinkTags(String(msg?.content ?? ''));
    const reasoning = String(msg?.reasoning_content ?? msg?.reasoning ?? '').trim();
    const toolCalls = (msg?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function.name,
      arguments: tc.function.arguments,
    }));

    if (reasoning) opts?.onThinkingDelta?.(reasoning, reasoning);
    if (rawContent) opts?.onContentDelta?.(rawContent, rawContent);

    const pTok = data.usage?.prompt_tokens ?? estimateMessagesTokens(messages);
    const cTok = data.usage?.completion_tokens ?? estimateTokens(rawContent + reasoning);
    return {
      content: rawContent || (toolCalls.length === 0 && reasoning ? reasoning.slice(-2000) : ''),
      reasoning: reasoning || undefined,
      toolCalls,
      usage: { promptTokens: pTok, completionTokens: cTok, totalTokens: data.usage?.total_tokens ?? pTok + cTok },
    };
  }

  // ==================== AI Search / Discovery / Drawer Dossier ====================

  public async aiSearch(query: string): Promise<HybridSearchResult> {
    const startTime = Date.now();
    const model = this.db.getActiveModel();
    const settings = this.db.getSettings();
    const localRes = this.searchService.searchLocal(query, 'hybrid', [], 24);
    const candidates = this.db.listProjectCandidates(30);

    if (!model) {
      return {
        ...localRes,
        mode: 'ai',
        aiSummary:
          '当前尚未配置 AI 模型，已使用本地混合检索（FTS5 全文 + 语义向量）为你找到最相关的结果。前往「模型与设置」接入模型后可解锁 AI 意图理解。',
        tookMs: Date.now() - startTime,
      };
    }

    const contextLines = [
      '【匹配的工作抽屉】',
      ...(localRes.drawers.length > 0
        ? localRes.drawers
            .slice(0, 6)
            .map((d) => `- ${d.name}（${d.category}，${d.dateLabel}，${d.itemCount}项）：${d.description}`)
        : ['（暂无直接匹配的抽屉）']),
      '【匹配的本地文件】',
      ...(localRes.files.length > 0
        ? localRes.files.slice(0, 12).map((h, i) => {
            const excerpt = sanitizeSnippetForCloud(h.snippet, settings).slice(0, 220);
            return `${i + 1}. ${h.file.name} | 路径: ${h.file.path} | 所属抽屉: ${h.drawerNames.join('、') || '未归档'} | 摘要: ${excerpt}`;
          })
        : ['（暂无直接匹配的文件）']),
      ...(localRes.files.length < 4 && candidates.length > 0
        ? [
            '【全盘扫描到的候选项目目录参考】',
            ...candidates
              .slice(0, 15)
              .map((c) => `- ${c.name} (${c.path}) · 代表文件: ${c.sampleFiles.slice(0, 4).join(', ')}`),
          ]
        : []),
    ].join('\n');

    let aiSummary = '';
    try {
      const synth = await this.chatComplete(
        model,
        [
          {
            role: 'system',
            content:
              '你是 Drawer（AI 本地工作档案库）的智能搜索总结助手。请严格基于下面给出的本地检索结果，用简洁清晰的中文告诉用户最可能要找的文件/工作抽屉在哪，并指出关键路径。严禁编造不存在的文件。',
          },
          { role: 'user', content: `用户搜索：${query}\n\n${contextLines}` },
        ],
        { maxTokens: MAX_TOKENS_LIMIT, temperature: 0.2 }
      );
      aiSummary = synth.content.trim();
    } catch (err) {
      aiSummary = `本地混合检索已完成（AI 总结暂不可用：${friendlyApiError(err instanceof Error ? err.message : String(err))}）。`;
    }

    return { ...localRes, mode: 'ai', aiSummary, tookMs: Date.now() - startTime };
  }

  public async discoverWithAi(): Promise<DiscoverySuggestion[]> {
    const heuristic = this.discoveryService.discoverHeuristic();
    const model = this.db.getActiveModel();
    const settings = this.db.getSettings();
    if (!model) return heuristic;

    const rawUnarchived = this.db.listUnarchivedFilesFiltered({ limit: 200000 }).items;
    const unarchived = rawUnarchived.filter((f) => !classifyUnarchivedNoise(f).noise);
    if (unarchived.length === 0) return heuristic;

    const groupResult = groupUnarchivedFiles(unarchived, this.db.listProjectCandidates(4000), 35);
    const watchedRoots = this.db.listRoots().map((r) => r.path);
    const safeGroups = groupResult.groups.filter((g) => {
      if (!g.isProject) return false;
      return !checkBroadArchiveFolder(g.path, {
        watchedRoots,
        unarchivedCountUnderFolder: g.fileCount,
      });
    });
    const validFolderMap = new Map(safeGroups.map((g) => [path.resolve(g.path).toLowerCase(), g]));

    const groupDigest = groupResult.groups
      .map((g, idx) => {
        const tag = g.isProject ? '项目目录' : '普通目录';
        return `${idx + 1}. [${tag}] ${g.name} | ${g.path} | ${g.fileCount} 项 | ${
          g.latest || '未知日期'
        } | 示例: ${g.samples.slice(0, 3).join(', ')}`;
      })
      .join('\n');

    const fileDigest = unarchived
      .slice(0, 140)
      .map((f, idx) => {
        const snippet =
          settings.privacyMode === 'metadata_only' || !f.contentExcerpt
            ? ''
            : ` | 摘要: ${sanitizeSnippetForCloud(f.contentExcerpt, settings).slice(0, 100)}`;
        return `${idx + 1}. ${f.name} | ${f.path} | 类型:${f.fileType} | 修改:${formatIsoDate(f.mtime)}${snippet}`;
      })
      .join('\n');

    try {
      const res = await this.chatComplete(
        model,
        [
          {
            role: 'system',
            content: `你是 Drawer 自动归档引擎。把未归档工作按项目聚类成虚拟抽屉（不移动原文件）。优先用 folderPaths 把整个项目/目录关联成一个抽屉（一个项目一个抽屉）；散落文件再用 filePaths 精确补充。只能使用给出的路径，严禁编造。只输出严格 JSON 数组，不要 Markdown 代码块：[{"name":"项目名","category":"软件开发|办公文档|商业项目|设计创意|个人研究","description":"简介","tags":["标签"],"reason":"理由","folderPaths":["完整目录路径"],"filePaths":["完整文件路径"]}]`,
          },
          {
            role: 'user',
            content: `【未归档分组（共 ${groupResult.totalGroups} 组，展示重点 ${groupResult.groups.length} 组；工作文件 ${unarchived.length} 个，已滤除工具链噪音）】\n${groupDigest}\n\n【最近未归档文件（示例 ${Math.min(140, unarchived.length)} 个）】\n${fileDigest}`,
          },
        ],
        { maxTokens: MAX_TOKENS_LIMIT, temperature: 0.25 }
      );

      const match = res.content.match(/\[[\s\S]*\]/);
      if (!match) return heuristic;

      const parsed = JSON.parse(match[0]) as Array<{
        name?: string;
        category?: string;
        description?: string;
        tags?: string[];
        reason?: string;
        folderPaths?: string[];
        filePaths?: string[];
      }>;

      const validPathMap = new Map(unarchived.map((f) => [f.path.toLowerCase(), f]));
      const aiSuggestions: DiscoverySuggestion[] = [];

      for (let i = 0; i < parsed.length; i++) {
        const p = parsed[i];
        if (!p.name) continue;
        const folderPaths = Array.isArray(p.folderPaths) ? p.folderPaths : [];
        const filePaths = Array.isArray(p.filePaths) ? p.filePaths : [];
        const matchedFolders = folderPaths
          .map((fp) => validFolderMap.get(path.resolve(fp).toLowerCase()))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));
        const matchedFiles = filePaths
          .map((fp) => validPathMap.get(path.resolve(fp).toLowerCase()))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        const itemMap = new Map<string, DiscoverySuggestion['items'][number]>();
        for (const g of matchedFolders) {
          itemMap.set(g.path.toLowerCase(), {
            filePath: g.path,
            displayName: g.name,
            itemType: 'folder',
            role: 'AI 项目聚类',
          });
        }
        for (const f of matchedFiles) {
          itemMap.set(f.path.toLowerCase(), {
            filePath: f.path,
            displayName: f.name,
            itemType: 'file',
            role: 'AI 聚类关联',
          });
        }
        const matchedItems = Array.from(itemMap.values());
        if (matchedItems.length === 0) continue;

        const latest =
          Math.max(
            ...matchedFiles.map((f) => f.mtime || 0),
            ...matchedFolders.map((g) => g.latestMtime || 0),
            0
          ) || Date.now();
        aiSuggestions.push({
          id: `ai_disc_${Date.now()}_${i}`,
          name: p.name.trim(),
          category: (p.category || '办公文档').trim(),
          description: (p.description || '').trim(),
          dateLabel: formatMonthLabel(latest),
          tags: Array.isArray(p.tags) ? p.tags.slice(0, 5) : [],
          confidence: 0.94,
          reason: p.reason || '由 AI 模型跨目录语义聚类发现',
          source: 'ai',
          items: matchedItems,
        });
      }

      if (aiSuggestions.length > 0) {
        const covered = new Set(aiSuggestions.flatMap((s) => s.items.map((it) => it.filePath.toLowerCase())));
        const extras = heuristic.filter((h) => !h.items.every((it) => covered.has(it.filePath.toLowerCase())));
        return [...aiSuggestions, ...extras].slice(0, 16);
      }
    } catch {
      // fallback
    }
    return heuristic;
  }

  private candidateToSuggestion(c: ProjectCandidate): DiscoverySuggestion {
    const category =
      c.kind === 'code_project'
        ? '软件开发'
        : c.kind === 'design_folder'
        ? '设计创意'
        : /(报价|合同|客户|合作|投标|财务|商业|预算)/.test(`${c.name} ${c.sampleFiles.join(' ')}`)
        ? '商业项目'
        : '办公文档';

    return {
      id: `cand_${c.id}`,
      name: c.name,
      category,
      description:
        c.snippet ||
        `位于 ${c.drive} 盘「${c.path}」，包含约 ${c.fileCount} 项（${c.sampleFiles.slice(0, 3).join('、') || c.markers.join('、')}）。`,
      dateLabel: formatMonthLabel(c.latestMtime || Date.now()),
      tags: Array.from(new Set([category, c.drive, ...c.markers.slice(0, 2)])),
      confidence: c.kind === 'code_project' ? 0.92 : 0.8,
      reason:
        c.kind === 'code_project'
          ? `检测到工程标识（${c.markers.slice(0, 3).join('、')}）`
          : `检测到包含 ${c.fileCount} 项工作资料的独立项目文件夹`,
      source: 'heuristic',
      items: [
        {
          filePath: c.path,
          displayName: c.name,
          itemType: 'folder',
          role: c.kind === 'code_project' ? '项目源码目录' : '项目工作目录',
        },
      ],
    };
  }

  public async analyzeFullDiskWithAi(): Promise<FullDiskAnalysisResult> {
    const candidates = this.db.listProjectCandidates(4000);
    const footprint = this.db.getFootprint();
    const localSuggestions = candidates.slice(0, 24).map((c) => this.candidateToSuggestion(c));
    return {
      summary: `全盘共扫描到 **${candidates.length}** 个独立候选项目文件夹，当前数据库占用 ${(footprint.dbSizeBytes / (1024 * 1024)).toFixed(2)} MB。`,
      suggestions: localSuggestions,
      candidateCount: candidates.length,
      usedAi: false,
      footprint,
    };
  }

  public async refreshDrawerDossier(drawerId: number, useAi: boolean): Promise<WorkDrawer | null> {
    const drawer = this.db.getDrawer(drawerId);
    if (!drawer) return null;

    const items = drawer.items ?? [];
    const settings = this.db.getSettings();
    const drives = drawer.drives.join('、') || '本地';
    const exts = Array.from(
      new Set(items.map((i) => i.ext || (i.itemType === 'folder' ? '文件夹' : '')).filter(Boolean))
    );
    const localSummary = `该工作档案聚合了分布在 ${drives} 的 ${items.length} 个关联文件/目录（包含 ${exts.slice(0, 5).join('、') || '多种资料'}），原文件保持在各自位置未做移动。`;

    const model = this.db.getActiveModel();
    if (!useAi || !model) {
      return this.db.updateDrawer(drawerId, {
        summary: drawer.summary || localSummary,
        description: drawer.description || localSummary,
      });
    }

    const itemContext: string[] = [];
    for (const it of items.slice(0, 12)) {
      let excerpt = '';
      if (it.itemType === 'file' && it.existsFlag && settings.privacyMode !== 'metadata_only') {
        const indexed = this.db.getIndexedFileByPath(it.filePath);
        const raw =
          indexed?.contentExcerpt ||
          (await extractFileText(it.filePath, {
            maxChars: 1200,
            maxFileSizeMb: settings.maxFileSizeMb,
            extraSensitivePatterns: settings.excludedPatterns,
          }));
        excerpt = sanitizeSnippetForCloud(raw, settings).slice(0, 450);
      }
      itemContext.push(
        `- [${it.itemType === 'folder' ? '目录' : '文件'}] ${it.displayName} (${it.filePath})${excerpt ? `\n  内容摘录: ${excerpt}` : ''}`
      );
    }

    try {
      const res = await this.chatComplete(
        model,
        [
          {
            role: 'system',
            content:
              '你是 Drawer 本地工作档案库助手。请根据工作抽屉关联的文件清单和内容摘录，生成结构化的项目工作档案。只返回 JSON：{"description":"一句话简介(<=45字)","summary":"详细项目档案总结(120字以内)","tags":["标签1","标签2"]}。',
          },
          {
            role: 'user',
            content: `抽屉名称：${drawer.name}\n当前分类：${drawer.category}\n关联项：\n${itemContext.join('\n')}`,
          },
        ],
        { maxTokens: MAX_TOKENS_LIMIT, temperature: 0.3 }
      );

      const match = res.content.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { description?: string; summary?: string; tags?: string[] };
        const updated = this.db.updateDrawer(drawerId, {
          description: parsed.description?.trim() || drawer.description || localSummary,
          summary: parsed.summary?.trim() || localSummary,
          tags: Array.isArray(parsed.tags) && parsed.tags.length > 0 ? parsed.tags.slice(0, 6) : drawer.tags,
        });
        this.db.addTimelineEvent(drawerId, {
          eventDate: formatIsoDate(Date.now()),
          title: 'AI 更新了工作档案摘要',
          detail: `使用模型 ${model.name}（${model.modelId}）重新梳理了关联资料`,
          eventType: 'ai_note',
        });
        return this.db.getDrawer(drawerId) ?? updated;
      }
    } catch {
      // fallback
    }

    return this.db.updateDrawer(drawerId, { summary: localSummary });
  }

  // ==================== COMMERCIAL-GRADE DESKTOP AGENT v2.0 ====================

  private buildUserContentWithAttachments(
    prompt: string,
    attachments?: ChatAttachment[],
    settings?: AppSettings
  ): string | OpenAIContentPart[] {
    if (!attachments || attachments.length === 0) return prompt;

    const textParts: string[] = [prompt];
    const imageUrls: string[] = [];

    for (const att of attachments) {
      if (att.kind === 'image' && att.dataUrl) {
        imageUrls.push(att.dataUrl);
        textParts.push(`[已附带图片：${att.name}${att.filePath ? ` (${att.filePath})` : ''}]`);
      } else {
        const rawText = att.extractedText || '';
        const safeText = settings ? redactSecrets(rawText) : rawText;
        textParts.push(
          `\n--- 用户上传的文件：${att.name}${att.filePath ? ` (${att.filePath})` : ''} ---\n${
            safeText ? safeText.slice(0, 22000) : '（未能提取文本，可能为二进制文件）'
          }\n--- 文件结束 ---`
        );
      }
    }

    const combinedText = textParts.join('\n');
    if (imageUrls.length === 0) return combinedText;

    const parts: OpenAIContentPart[] = [{ type: 'text', text: combinedText }];
    for (const url of imageUrls) {
      parts.push({ type: 'image_url', image_url: { url } });
    }
    return parts;
  }

  /**
   * Reconstructs the FULL multi-turn conversation history INCLUDING EVERY tool_call and tool output
   * from previous turns so the Agent NEVER suffers cross-turn tool amnesia!
   */
  private buildFullHistoryMessages(
    systemPrompt: string,
    existingMsgs: ChatMessage[]
  ): OpenAIMessage[] {
    const history: OpenAIMessage[] = [{ role: 'system', content: systemPrompt }];
    const recentMsgs = existingMsgs.slice(-24);
    const recentStartIdx = Math.max(0, recentMsgs.length - 6);

    for (let idx = 0; idx < recentMsgs.length; idx++) {
      const m = recentMsgs[idx];
      const isRecent = idx >= recentStartIdx;

      if (m.role === 'user') {
        let userText = m.content;
        if (m.attachments && m.attachments.length > 0) {
          const attNotes = m.attachments.map((a) =>
            a.kind === 'image'
              ? `[历史附带图片：${a.name}]`
              : `[历史附带文件：${a.name}${a.filePath ? ` (${a.filePath})` : ''}${
                  a.extractedText ? `\n摘要：${a.extractedText.slice(0, isRecent ? 2500 : 800)}` : ''
                }]`
          );
          userText = `${userText}\n${attNotes.join('\n')}`;
        }
        history.push({ role: 'user', content: userText });
        continue;
      }

      // Assistant message: replay full structured parts (round-by-round assistant tool_calls + tool outputs!)
      if (m.parts && m.parts.length > 0) {
        const rounds = new Map<
          number,
          { texts: string[]; tools: Array<Extract<AgentMessagePart, { type: 'tool' }>> }
        >();
        for (const p of m.parts) {
          const r = p.round || 1;
          const bucket = rounds.get(r) ?? { texts: [], tools: [] };
          if (p.type === 'text' && p.text.trim()) bucket.texts.push(p.text.trim());
          else if (p.type === 'tool') bucket.tools.push(p);
          rounds.set(r, bucket);
        }

        const sortedRoundKeys = Array.from(rounds.keys()).sort((a, b) => a - b);
        const maxToolOutLen = isRecent ? 5000 : 1600;

        for (const rk of sortedRoundKeys) {
          const bucket = rounds.get(rk)!;
          const roundText = bucket.texts.join('\n').trim();
          if (bucket.tools.length > 0) {
            history.push({
              role: 'assistant',
              content: roundText || null,
              tool_calls: bucket.tools.map((t) => ({
                id: t.toolCallId,
                type: 'function',
                function: {
                  name: t.name,
                  arguments: JSON.stringify(t.args ?? {}),
                },
              })),
            });
            for (const t of bucket.tools) {
              const rawOut = t.output || t.summary || '（无输出）';
              const trimmedOut =
                rawOut.length > maxToolOutLen
                  ? `${rawOut.slice(0, maxToolOutLen)}\n...[历史输出已裁剪，原始 ${rawOut.length} 字符]`
                  : rawOut;
              history.push({
                role: 'tool',
                tool_call_id: t.toolCallId,
                content: trimmedOut,
              });
            }
          } else if (roundText) {
            history.push({ role: 'assistant', content: roundText });
          }
        }
      } else {
        // Legacy fallback for messages created before v2.0
        let content = m.content;
        if (m.toolTraces && m.toolTraces.length > 0) {
          const traceNote = m.toolTraces
            .map((tr) => `[曾调用 ${tr.tool}(${JSON.stringify(tr.args).slice(0, 120)}) -> ${tr.summary}]`)
            .join('\n');
          content = `${traceNote}\n\n${content}`;
        }
        history.push({ role: 'assistant', content: content.slice(0, isRecent ? 6000 : 2500) });
      }
    }

    return history;
  }

  public startFullDiskAiAgent(options?: { sessionId?: string; rescanDrives?: string[] }): { sessionId: string } {
    const rescanDrives = options?.rescanDrives;
    const isRescan = Array.isArray(rescanDrives);
    const existingCount = this.db.listProjectCandidates(4000).length;
    const title = isRescan ? `全盘扫描与 AI 项目盘点` : `全盘项目 AI 盘点（${existingCount} 个候选）`;
    const session = options?.sessionId ? { id: options.sessionId } : this.db.createChatSession(title);
    const prompt = isRescan
      ? `系统已为我执行本机全盘扫描（包含 C 盘用户与 Agent 目录）。请直接基于扫描结果，严格排除商业软件安装目录、系统文件、运行库与依赖缓存，筛选出真正由我本人做的或我让 AI Agent 创建的独立项目文件夹，按类别整理并用 propose_drawer_action 给出核心项目的虚拟抽屉建议。`
      : `请帮我全面盘点已扫描出的 ${existingCount} 个独立候选项目文件夹：严格排除商业软件、系统文件与库文件，筛选出真正由我本人做的或我让 AI Agent 创建的工作项目，按类别梳理并用 propose_drawer_action 给出核心项目的虚拟抽屉整理建议。`;
    this.startAgentMessageAsync(session.id, prompt, undefined, { fullDiskMode: true, rescanDrives });
    return { sessionId: session.id };
  }

  public startAgentMessageAsync(
    sessionId: string,
    prompt: string,
    attachments?: ChatAttachment[],
    opts?: { fullDiskMode?: boolean; rescanDrives?: string[]; skipSaveUserMessage?: boolean }
  ): { started: boolean } {
    if (this.activeRuns.get(sessionId)?.status === 'running') {
      this.cancelRun(sessionId);
    }

    const liveState: AgentLiveState = {
      runId: `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId,
      status: 'running',
      phase: opts?.rescanDrives ? 'scanning' : 'preparing',
      phaseLabel: opts?.rescanDrives ? '正在启动全盘极速扫描…' : 'AI 正在理解你的需求…',
      startedAt: Date.now(),
      currentRound: 1,
      maxRounds: MAX_AGENT_ROUNDS,
      parts: [],
      todos: [],
      steps: [],
      thinkingText: '',
      streamText: '',
    };
    this.emitProgress(liveState);

    void this.runWorkspaceAgent(sessionId, prompt, attachments, {
      ...opts,
      existingLiveState: liveState,
    });
    return { started: true };
  }

  public async editAndResend(
    sessionId: string,
    messageId: number,
    newPrompt: string
  ): Promise<{ started: boolean }> {
    this.cancelRun(sessionId);
    const msgs = this.db.getChatMessages(sessionId);
    const target = msgs.find((m) => m.id === messageId);
    this.db.deleteChatMessagesFrom(sessionId, messageId);
    return this.startAgentMessageAsync(sessionId, newPrompt, target?.attachments);
  }

  public async regenerateAssistantMessage(
    sessionId: string,
    assistantMessageId: number
  ): Promise<{ started: boolean }> {
    this.cancelRun(sessionId);
    const msgs = this.db.getChatMessages(sessionId);
    const idx = msgs.findIndex((m) => m.id === assistantMessageId);
    if (idx <= 0) return { started: false };
    let userMsg: ChatMessage | null = null;
    for (let i = idx - 1; i >= 0; i--) {
      if (msgs[i].role === 'user') {
        userMsg = msgs[i];
        break;
      }
    }
    if (!userMsg) return { started: false };
    this.db.deleteChatMessagesFrom(sessionId, assistantMessageId);
    return this.startAgentMessageAsync(sessionId, userMsg.content, userMsg.attachments, {
      skipSaveUserMessage: true,
    });
  }

  private estimateSessionContextTokens(
    sessionId: string,
    msgs: ChatMessage[],
    prompt: string
  ): number {
    let chatTokens = 0;
    for (const m of msgs) chatTokens += estimateChatMessageTokens(m);
    let transcriptTokens = 0;
    const transcript = this.db.getSessionPiTranscript(sessionId);
    if (transcript.length > 0) {
      try {
        transcriptTokens = estimateTokens(JSON.stringify(transcript));
      } catch {
        transcriptTokens = 0;
      }
    }
    return Math.max(chatTokens, transcriptTokens) + estimateTokens(prompt);
  }

  public async summarizeAgentContext(
    messages: unknown[],
    previousSummary?: string
  ): Promise<string> {
    return this.summarizeTranscript(
      serializeAgentMessagesForSummary(messages),
      previousSummary
    );
  }

  private async summarizeTranscript(
    transcript: string,
    previousSummary?: string
  ): Promise<string> {
    const model = this.db.getActiveModel();
    if (!model) return '';
    const settings = this.db.getSettings();
    const effectiveContextWindow =
      Number(buildPiModel(model, settings.contextWindowTokens).contextWindow) ||
      Number(settings.contextWindowTokens) ||
      409600;
    const contextChars = Math.max(
      40_000,
      Math.floor(effectiveContextWindow * 1.2)
    );
    const maxChars = Math.min(1_500_000, contextChars);
    const clipped =
      transcript.length > maxChars
        ? `[更早的内容已截断]\n${transcript.slice(-maxChars)}`
        : transcript;
    let summaryPrompt = `<conversation>\n${clipped}\n</conversation>\n\n`;
    if (previousSummary) {
      summaryPrompt += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n${COMPACTION_UPDATE_INSTRUCTIONS}`;
    } else {
      summaryPrompt += COMPACTION_INSTRUCTIONS;
    }
    try {
      const res = await this.chatComplete(
        model,
        [
          {
            role: 'system',
            content:
              '你是 Drawer 的上下文压缩引擎。你的输出会作为后续 Agent 对话的唯一历史检查点，必须结构化、信息密度高、可继续执行。',
          },
          { role: 'user', content: summaryPrompt },
        ],
        { maxTokens: 8192, temperature: 0.2, retries: 2 }
      );
      return res.content.trim();
    } catch {
      return '';
    }
  }

  public async compactSession(
    sessionId: string
  ): Promise<{ ok: boolean; summary?: string; message: string }> {
    const msgs = this.db.getChatMessages(sessionId);
    if (msgs.length < 4) {
      return { ok: false, message: '当前对话消息较少，暂不需要压缩上下文。' };
    }
    const previousSummary = msgs[0]?.isCompacted
      ? msgs[0].content.replace(/^>\s*🗜️[^\n]*\n+/, '').trim()
      : '';
    const start = previousSummary ? 1 : 0;
    // Pi keeps roughly keepRecentTokens of the newest conversation verbatim.
    const keepRecentTokens = 20_000;
    let accumulated = 0;
    let cut = msgs.length;
    for (let i = msgs.length - 1; i >= start; i--) {
      accumulated += estimateChatMessageTokens(msgs[i]);
      if (accumulated >= keepRecentTokens) {
        cut = i;
        break;
      }
    }
    if (cut <= start) cut = msgs.length;
    // Start the kept tail at a user turn, never in the middle of a tool call.
    while (cut > start && msgs[cut]?.role !== 'user') cut--;
    // A single huge message (or no user boundary) can leave nothing older;
    // summarize the whole history instead of leaving the context over budget.
    if (cut <= start) cut = msgs.length;

    const older = msgs.slice(start, cut);
    const keep = msgs.slice(cut);
    if (older.length === 0) {
      return { ok: false, message: '当前上下文主要是最近消息，暂不需要压缩。' };
    }

    const hasModel = !!this.db.getActiveModel();
    let summary = await this.summarizeTranscript(
      serializeChatMessagesForSummary(older),
      previousSummary || undefined
    );

    // Never replace usable history with a six-message fallback after a
    // transient API failure. Fail closed and let the user retry.
    if (!summary && hasModel) {
      return {
        ok: false,
        message: '摘要模型调用失败，已保留原始历史。请检查网络/API Key 后重试。',
      };
    }

    if (!summary) {
      summary = `### 上下文压缩快照（原 ${msgs.length} 条消息）\n\n${serializeChatMessagesForSummary(
        older.slice(-6)
      ).slice(0, 12_000)}`;
    }

    const finalMd = `> 🗜️ **已压缩历史上下文（原 ${msgs.length} 条 → 摘要 + 保留最近 ${keep.length} 条）** — 后续对话将基于此快照继续：\n\n${summary}`;
    this.db.replaceSessionWithCompactedSummary(sessionId, finalMd, keep);
    return {
      ok: true,
      summary: finalMd,
      message: `已将 ${older.length} 条历史消息压缩为结构化快照，保留最近 ${keep.length} 条消息`,
    };
  }

  public async runWorkspaceAgent(
    sessionId: string,
    prompt: string,
    attachments?: ChatAttachment[],
    opts?: {
      fullDiskMode?: boolean;
      rescanDrives?: string[];
      existingLiveState?: AgentLiveState;
      skipSaveUserMessage?: boolean;
    }
  ): Promise<ChatMessage> {
    let existingMsgs = this.db.getChatMessages(sessionId);
    const controller = new AbortController();
    this.abortControllers.set(sessionId, controller);

    const live: AgentLiveState = opts?.existingLiveState ?? {
      runId: `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sessionId,
      status: 'running',
      phase: 'preparing',
      phaseLabel: 'AI 正在理解你的需求…',
      startedAt: Date.now(),
      currentRound: 1,
      maxRounds: MAX_AGENT_ROUNDS,
      parts: [],
      todos: [],
      steps: [],
      thinkingText: '',
      streamText: '',
    };

    const model = this.db.getActiveModel();
    const settings = this.db.getSettings();
    const stats = this.db.getDashboardStats();

    // Pi-style automatic compaction: summarize old history BEFORE sending the
    // new prompt, keep a recent tail verbatim, then continue with fresh room.
    const effectiveContextWindow = model
      ? Number(buildPiModel(model, settings.contextWindowTokens).contextWindow) ||
        Number(settings.contextWindowTokens) ||
        409600
      : Number(settings.contextWindowTokens) || 409600;
    const configuredThreshold = Math.max(0, Number(settings.compactThresholdTokens) || 0);
    const threshold = Math.min(
      configuredThreshold,
      Math.floor(effectiveContextWindow * 0.85)
    );
    if (
      model &&
      !opts?.skipSaveUserMessage &&
      prompt.trim().toLowerCase() !== '/compact' &&
      threshold > 0 &&
      existingMsgs.length >= 4
    ) {
      const estimated = this.estimateSessionContextTokens(sessionId, existingMsgs, prompt);
      if (estimated >= threshold) {
        live.phaseLabel = `上下文约 ${Math.round(estimated / 1000)}k tokens，达到 ${Math.round(
          threshold / 1000
        )}k 阈值，正在自动压缩历史…`;
        this.emitProgress(live);
        try {
          const compactRes = await this.compactSession(sessionId);
          if (compactRes.ok) {
            existingMsgs = this.db.getChatMessages(sessionId);
            live.parts.push({
              id: `part_compact_${Date.now()}`,
              type: 'tool',
              round: 0,
              toolCallId: `compact_${Date.now()}`,
              name: 'compact_context',
              label: '自动压缩上下文',
              args: { estimated, threshold },
              status: 'done',
              summary: compactRes.message,
              output: compactRes.summary?.slice(0, 6000),
            });
            live.phaseLabel = `${compactRes.message}；继续执行当前请求…`;
          } else {
            live.phaseLabel = compactRes.message;
          }
        } catch (err) {
          live.phaseLabel = `自动压缩失败（${
            err instanceof Error ? err.message : String(err)
          }），继续执行…`;
        }
        this.emitProgress(live);
      }
    }

    if (!opts?.skipSaveUserMessage) {
      if (existingMsgs.length === 0) {
        this.db.updateChatSessionTitle(
          sessionId,
          prompt.trim().slice(0, 28) || (attachments?.[0]?.name ?? '新工作对话')
        );
      }
      this.db.saveChatMessage({
        sessionId,
        role: 'user',
        content: prompt,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
      });
    }

    // Intercept slash command /compact directly!
    if (prompt.trim().toLowerCase() === '/compact') {
      const compactRes = await this.compactSession(sessionId);
      const liveDone: AgentLiveState = opts?.existingLiveState ?? {
        runId: `run_${Date.now()}`,
        sessionId,
        status: 'done',
        phase: 'done',
        phaseLabel: compactRes.message,
        startedAt: Date.now(),
        currentRound: 1,
        maxRounds: MAX_AGENT_ROUNDS,
        parts: [],
        todos: [],
        steps: [],
        thinkingText: '',
        streamText: '',
      };
      liveDone.status = 'done';
      liveDone.phase = 'done';
      liveDone.phaseLabel = compactRes.message;
      this.emitProgress(liveDone);
      this.abortControllers.delete(sessionId);
      const msgsAfter = this.db.getChatMessages(sessionId);
      return (
        msgsAfter.find((m) => m.isCompacted) ??
        this.db.saveChatMessage({
          sessionId,
          role: 'assistant',
          content: compactRes.message,
        })
      );
    }

    if (!model) {
      live.status = 'done';
      live.phase = 'done';
      live.phaseLabel = '本地离线引擎已完成';
      this.emitProgress(live);
      this.abortControllers.delete(sessionId);
      return this.runOfflineAssistant(sessionId, prompt, undefined, true);
    }

    const toolTraces: AgentToolTrace[] = [];
    const referencedPaths = new Set<string>();
    const proposals: AgentProposal[] = [];

    const drives = this.scanner.listWindowsDrives();
    const memories = this.db.listAgentMemories();
    const customRules = (settings.agentCustomRules || '').trim();

    const memoryBlock =
      memories.length > 0
        ? `\n\n【跨会话长期记忆】\n${memories.slice(0, 30).map((m) => `- [${m.category}] ${m.content}`).join('\n')}`
        : '';
    const rulesBlock = customRules ? `\n\n【用户自定义全局规则（必须严格遵守）】\n${customRules}` : '';

    const systemPrompt = `你是 **Drawer（抽屉）** 的商用级本地桌面 AI Agent（底层由开源 Pi Agent Core 驱动），运行在用户的 Windows 电脑上。
你的核心工作方式：
1. **按需精准调用工具**：普通闲聊或分析刚上传的图片/文件时直接回答；涉及查本机文件、代码搜索、执行命令、联网检索、修改文件、全盘盘点时，主动使用最合适的工具：
   - 找文件用 \`glob_files\`，搜文件内容用 \`grep_search\`，看目录用 \`inspect_directory\`，分段看大文件用 \`read_file\`（带行号）。
   - 修改已有文件优先用 \`edit_file\`（生成红绿 Diff 预览，安全精准），新建文件用 \`write_file\`，移动/删除用 \`file_manage\`。
   - 执行本机 PowerShell 命令统一用 \`run_command\`（UTF-8 输出无乱码；权限模式由系统自动把关）。
   - 需要查外部资料或开源项目时，可调用 \`web_search\` 和 \`fetch_url\`。
   - 多步骤复杂任务可调用 \`todo_write\` 向用户实时展示任务清单与完成进度。
   - 若用户表达了持久习惯/目录偏好，可调用 \`save_memory\` 记住它。
   - 整理项目到虚拟抽屉时，先 \`list_unarchived_files\` 读取未归档清单；明确要求归档/直接执行时用 \`archive_files\` 批量归档，只说「梳理/看看/给建议」时用 \`propose_drawer_action\`（虚拟抽屉不移动原文件）。用户要求「不放入抽屉 / 归入 none / 直接清掉未归档」时，用 \`archive_files\` 并设置 to_none=true。\n2. **未归档整理工作流（用户提到「未归档 / 整理 / 归档 / 分类 / 梳理工作」时先判断意图）**：\n   a. 先用 \`list_unarchived_files\` 读取真实未归档清单（默认按项目/目录聚合，毫秒级，不扫描磁盘）；需要精确文件时用 view="files" 配合 query/ext/file_type/dir_prefix/group_path 过滤。严禁重复全盘扫描，也不要用 glob/grep 盲扫未归档文件。\n   b. 结合 \`list_drawers\` 已有抽屉：主题匹配就复用（drawer_id/drawer_name），明显属于新项目再新建（new_drawer）。先判断意图：用户说「梳理 / 看看 / 给建议」时，用 \`propose_drawer_action\` 生成建议卡片等确认；用户说「归档 / 整理进去 / 直接执行 / 快速分类归档」时，每批用 \`archive_files\` 直接写入虚拟抽屉（只建立关联，不移动/删除原文件，可随时移除），不要只生成建议卡片，也不要逐个文件询问。\n   c. 一个项目/主题一批；大目录可用 as_folders=true 整体关联项目文件夹，散落文件用 select 的 query/ext 精确选择；单批最多 500 项，可分多批。用户不想建抽屉、只想让文件离开未归档时，用 to_none=true（不放入任何抽屉，可在全盘发现页恢复），不要为了清空未归档而硬造抽屉。工具默认跳过 msys64/miniforge/node_modules/cargo registry/编译产物等噪音，不要建议归档这些。\n   d. 用 \`todo_write\` 展示批次进度；结束时汇总：归档了多少项、进入哪些抽屉、还剩多少未归档。\n3. **多轮连贯**：你可以完整看到本会话此前所有的工具调用与结果，不要重复做无意义的重复查询；如果系统已经完成了全盘扫描并把结果附在用户消息里，绝不要再重复扫描！如果某工具被用户拒绝，立刻尊重决定，不要强行重试。
4. **清晰诚实**：使用简洁有条理的 Markdown 排版，引用本机文件/目录时写出完整路径，绝不编造未读过的文件内容。
本机概况：盘符 ${drives.map((d) => d.letter).join('/')} · 已有抽屉 ${stats.drawerCount} 个 · 已索引文件 ${stats.indexedFileCount} 个 · 未归档工作文件 ${stats.unarchivedWorkCount} 个（另有 ${stats.unarchivedNoiseCount} 个工具链/缓存噪音，已自动忽略） · 候选项目 ${this.db.getFootprint().candidateCount} 个 · 权限模式 ${settings.agentPermissionMode || 'auto_safe'} · 隐私策略 ${settings.privacyMode} · 上下文窗口 ${Math.round((settings.contextWindowTokens || 0) / 1000)}k tokens（达到 ${Math.round((settings.compactThresholdTokens || 0) / 1000)}k 自动压缩）。${rulesBlock}${memoryBlock}`;

    const historyForReplay = opts?.skipSaveUserMessage
      ? existingMsgs.filter((m, i) => !(i === existingMsgs.length - 1 && m.role === 'user'))
      : existingMsgs;

    let userPromptText = prompt;
    let didJustFullDiskScan = false;
    let justScannedSummary = '';

    if (opts?.fullDiskMode) {
      if (Array.isArray(opts.rescanDrives)) {
        const drivesToScan =
          opts.rescanDrives.length > 0
            ? opts.rescanDrives
            : this.scanner.listWindowsDrives().map((d) => d.path);
        const scanToolPart: Extract<AgentMessagePart, { type: 'tool' }> = {
          id: `part_scan_${Date.now()}`,
          type: 'tool',
          round: 0,
          toolCallId: `scan_${Date.now()}`,
          name: 'rescan_workspace',
          label: `全盘扫描 ${drivesToScan.map((d) => d.slice(0, 2)).join(' / ')}（含 C 盘与 Agent 目录）`,
          args: { scope: 'full_disk', drives: drivesToScan },
          status: 'running',
          summary: '正在扫描独立项目文件夹…',
        };
        live.parts.push(scanToolPart);
        live.phase = 'scanning';
        live.phaseLabel = `正在全盘扫描 ${drivesToScan.map((d) => d.slice(0, 2)).join('/')}…`;
        this.emitProgress(live);

        let lastScanEmit = 0;
        const scanT0 = Date.now();
        const offScan = this.scanner.onProgress((ev) => {
          const now = Date.now();
          if (now - lastScanEmit < 160 && ev.status === 'scanning') return;
          lastScanEmit = now;
          const curDir = ev.currentFile ? ev.currentFile.slice(0, 56) : '';
          scanToolPart.summary = `已扫 ${ev.scannedDirs ?? 0} 个目录 · 发现 ${ev.candidateCount ?? 0} 个独立项目${curDir ? ` · ${curDir}` : ''}`;
          live.phase = 'scanning';
          live.phaseLabel = `全盘扫描中：已发现 ${ev.candidateCount ?? 0} 个独立候选项目`;
          this.emitProgress(live);
        });

        try {
          const scanRes = await this.scanner.fullDiskScan(drivesToScan);
          didJustFullDiskScan = true;
          const scanSec = ((Date.now() - scanT0) / 1000).toFixed(1);
          scanToolPart.status = 'done';
          scanToolPart.durationMs = Date.now() - scanT0;
          scanToolPart.summary = `扫描完成（${scanSec}s）：检查 ${scanRes.scannedDirs} 目录，发现 ${scanRes.candidateCount} 个独立无嵌套项目（库占用 ${(scanRes.footprint.dbSizeBytes / 1048576).toFixed(2)} MB）`;
          scanToolPart.output = scanToolPart.summary;
          justScannedSummary = `系统刚刚已经为你完成了全盘扫描（耗时 ${scanSec}s，检查 ${scanRes.scannedDirs} 目录，发现 ${scanRes.candidateCount} 个独立无嵌套项目文件夹），最新结果已全部入库并附在下方，请**直接分析**，绝对不要尝试重复扫描！`;
          this.emitProgress(live);
          toolTraces.push({
            tool: 'rescan_workspace',
            args: { scope: 'full_disk', drives: drivesToScan },
            summary: scanToolPart.summary,
          });
        } finally {
          offScan();
        }
      }

      const allCands = this.db.listProjectCandidates(4000);
      const byDriveList = new Map<string, ProjectCandidate[]>();
      for (const c of allCands) {
        const arr = byDriveList.get(c.drive) ?? [];
        arr.push(c);
        byDriveList.set(c.drive, arr);
      }
      const driveSummary = Array.from(byDriveList.entries())
        .map(([d, arr]) => `${d}盘 ${arr.length}个`)
        .join(' / ');

      const driveKeys = Array.from(byDriveList.keys()).sort();
      const quotaPerDrive = Math.max(24, Math.floor(140 / Math.max(1, driveKeys.length)));
      const balanced: ProjectCandidate[] = [];
      for (const dk of driveKeys) {
        const list = byDriveList.get(dk) ?? [];
        const sorted = [...list].sort((a, b) => {
          const aAgent = a.markers.includes('Agent项目') ? 2 : a.kind === 'code_project' ? 1 : 0;
          const bAgent = b.markers.includes('Agent项目') ? 2 : b.kind === 'code_project' ? 1 : 0;
          if (aAgent !== bAgent) return bAgent - aAgent;
          return (b.latestMtime || 0) - (a.latestMtime || 0);
        });
        balanced.push(...sorted.slice(0, quotaPerDrive));
      }

      const detailed = balanced.slice(0, 140).map((c, i) => {
        const snip =
          settings.privacyMode === 'metadata_only' || !c.snippet
            ? ''
            : ` | ${redactSecrets(c.snippet).slice(0, 60)}`;
        const tag = c.markers.includes('Agent项目') ? '[Agent项目] ' : '';
        return `${i + 1}. ${tag}${c.name} (${c.kind}) | ${c.path} | ${c.fileCount}项 | ${c.sampleFiles.slice(0, 3).join(',')} | ${formatMonthLabel(c.latestMtime)}${snip}`;
      });

      userPromptText = `${justScannedSummary ? `【系统执行回执】${justScannedSummary}\n\n` : ''}${prompt}

【严格筛选与建抽屉规则】
1. 全盘扫描已经完成！如需查看某盘更多候选项目，直接调用 \`list_project_candidates(drive="C:")\` 等按盘分页查询即可。
2. 所有候选项目均为**相互独立、无嵌套关系的子文件夹**（不包含盘符根目录，也不是单个散落文件）。
3. 必须识别并排除任何混入的商业软件安装目录、系统组件、SDK/第三方库/依赖包/临时下载缓存。
4. 重点识别出真正由用户本人做的，或用户让 AI Agent（如 Antigravity/Codex/Claude/Cursor 等在 C:\\Users\\...\\.gemini 等目录）创建的项目文件夹。
5. 调用 \`propose_drawer_action\` 生成项目抽屉建议时，每个建议只需关联对应的**项目文件夹本身（itemType: "folder"）**，不要关联单个散落文件（确认创建后用户可在抽屉详情中一键补充寻找散落的相关文件）。
6. 务必覆盖 C 盘、D 盘、E 盘等所有盘符的重要项目，不要遗漏 C 盘上的 Agent 项目。

【最新全盘扫描统计】共 ${allCands.length} 个独立候选项目文件夹（${driveSummary || '0个'}）。
【跨盘均衡抽样清单（共 ${detailed.length} 个重点候选）】
${detailed.join('\n')}`;
    }

    try {
      const piResult = await runPiAgentTurn({
        db: this.db,
        scanner: this.scanner,
        searchService: this.searchService,
        model,
        settings,
        sessionId,
        systemPrompt,
        userPromptText,
        attachments,
        existingMsgs: historyForReplay,
        live,
        referencedPaths,
        proposals,
        toolTraces,
        excludeRescanTool: didJustFullDiskScan,
        emitProgress: (st) => this.emitProgress(st),
        requestApproval: (req) => this.requestLiveApproval(sessionId, live, controller, req),
        executeFileOp: (op) => this.executeFileOperation(op),
        onAgentCreated: (agent) => {
          this.activePiAgents.set(sessionId, agent);
        },
        summarizeContext: (messages, previousSummary) =>
          this.summarizeAgentContext(messages, previousSummary),
      });

      this.activePiAgents.delete(sessionId);
      this.abortControllers.delete(sessionId);

      // Persist Pi Agent Core's native lossless transcript for zero-amnesia multi-turn continuity!
      if (piResult.transcript.length > 0 && !piResult.errorMessage) {
        this.db.saveSessionPiTranscript(sessionId, piResult.transcript);
      }

      if (piResult.aborted || controller.signal.aborted) {
        const partialText = live.parts
          .filter((p): p is Extract<AgentMessagePart, { type: 'text' }> => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
          .trim();
        const saved = this.db.saveChatMessage({
          sessionId,
          role: 'assistant',
          content: partialText ? `${partialText}\n\n> ⏹️ 已手动停止生成。` : '> ⏹️ 已手动停止本次 AI 任务。',
          parts: live.parts.length > 0 ? live.parts : undefined,
          usage: piResult.usage,
          toolTraces: toolTraces.length > 0 ? toolTraces : undefined,
          proposals: proposals.length > 0 ? proposals : undefined,
        });
        live.status = 'cancelled';
        live.phase = 'cancelled';
        live.phaseLabel = '已停止生成';
        this.emitProgress(live);
        return saved;
      }

      if (piResult.errorMessage) {
        if (live.parts.length > 0 && live.streamText.trim().length >= 60) {
          const saved = this.db.saveChatMessage({
            sessionId,
            role: 'assistant',
            content: `${live.streamText.trim()}\n\n> ⚠️ 输出流中途中断（${friendlyApiError(piResult.errorMessage)}），以上为已生成内容。`,
            parts: live.parts,
            usage: piResult.usage,
            toolTraces: toolTraces.length > 0 ? toolTraces : undefined,
            proposals: proposals.length > 0 ? proposals : undefined,
          });
          live.status = 'done';
          live.phase = 'done';
          live.phaseLabel = '已保存已生成内容';
          this.emitProgress(live);
          return saved;
        }
        throw new Error(piResult.errorMessage);
      }

      const textParts = live.parts.filter(
        (p): p is Extract<AgentMessagePart, { type: 'text' }> => p.type === 'text' && Boolean(p.text.trim())
      );
      const finalAnswer =
        textParts[textParts.length - 1]?.text.trim() ||
        (proposals.length > 0
          ? '已完成分析并生成下方操作建议卡片，请确认后执行。'
          : '已完成全部工具执行与分析，请查看上方执行时间线。');

      const savedMsg = this.db.saveChatMessage({
        sessionId,
        role: 'assistant',
        content: finalAnswer,
        parts: live.parts,
        usage: piResult.usage,
        toolTraces: toolTraces.length > 0 ? toolTraces : undefined,
        referencedPaths: referencedPaths.size > 0 ? Array.from(referencedPaths).slice(0, 16) : undefined,
        proposals: proposals.length > 0 ? proposals : undefined,
      });

      live.status = 'done';
      live.phase = 'done';
      live.phaseLabel = '已完成';
      live.usage = piResult.usage;
      this.emitProgress(live);
      return savedMsg;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.activePiAgents.delete(sessionId);
      this.abortControllers.delete(sessionId);

      if (controller.signal.aborted) {
        const partialText = live.parts
          .filter((p): p is Extract<AgentMessagePart, { type: 'text' }> => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
          .trim();
        const saved = this.db.saveChatMessage({
          sessionId,
          role: 'assistant',
          content: partialText ? `${partialText}\n\n> ⏹️ 已手动停止生成。` : '> ⏹️ 已手动停止本次 AI 任务。',
          parts: live.parts.length > 0 ? live.parts : undefined,
          toolTraces: toolTraces.length > 0 ? toolTraces : undefined,
          proposals: proposals.length > 0 ? proposals : undefined,
        });
        live.status = 'cancelled';
        live.phase = 'cancelled';
        live.phaseLabel = '已停止生成';
        this.emitProgress(live);
        return saved;
      }

      live.status = 'error';
      live.phase = 'error';
      live.phaseLabel = '模型调用失败';
      live.errorMessage = errMsg;
      this.emitProgress(live);

      if (/image_url|vision|multimodal/i.test(errMsg)) {
        return this.db.saveChatMessage({
          sessionId,
          role: 'assistant',
          content: `> ⚠️ ${friendlyApiError(errMsg)}`,
        });
      }

      return this.runOfflineAssistant(sessionId, prompt, errMsg, true);
    }
  }

  private async executeFileOperation(
    op: NonNullable<AgentProposal['fileOp']>
  ): Promise<{ ok: boolean; output: string }> {
    const src = path.resolve(op.sourcePath);
    const dst = op.targetPath ? path.resolve(op.targetPath) : '';
    try {
      let out = '';
      if (op.kind === 'mkdir') {
        fs.mkdirSync(src, { recursive: true });
        out = `已创建目录：${src}`;
      } else if (op.kind === 'create_file' || op.kind === 'write_file') {
        fs.mkdirSync(path.dirname(src), { recursive: true });
        fs.writeFileSync(src, op.content ?? '', 'utf8');
        out = `已写入文件：${src}`;
      } else if (op.kind === 'rename' || op.kind === 'move') {
        if (!dst) throw new Error('缺少目标路径');
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(src, dst);
        out = `已移动/重命名：${src} -> ${dst}`;
      } else if (op.kind === 'copy') {
        if (!dst) throw new Error('缺少目标路径');
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.cpSync(src, dst, { recursive: true });
        out = `已复制：${src} -> ${dst}`;
      } else if (op.kind === 'trash') {
        await shell.trashItem(src);
        out = `已安全移入 Windows 回收站：${src}`;
      }
      return { ok: true, output: out || '文件操作完成' };
    } catch (err) {
      return { ok: false, output: `文件操作失败：${err instanceof Error ? err.message : String(err)}` };
    }
  }

  private async runOfflineAssistant(
    sessionId: string,
    prompt: string,
    apiError?: string,
    userAlreadySaved = false
  ): Promise<ChatMessage> {
    if (!userAlreadySaved) {
      this.db.saveChatMessage({ sessionId, role: 'user', content: prompt });
    }

    const q = prompt.trim();
    const referencedPaths: string[] = [];
    const proposals: AgentProposal[] = [];
    const lines: string[] = [];

    if (apiError) {
      lines.push(`> ⚠️ ${friendlyApiError(apiError)} 已自动切换为 **Drawer 本地智能引擎** 为你先给出检索结果：\n`);
    } else {
      lines.push(`> ℹ️ 当前尚未配置云端/本地大模型，以下由 **Drawer 本地检索引擎** 直接分析本机档案生成：\n`);
    }

    if (/重新扫描|扫描一下/.test(q)) {
      const res = await this.scanner.fullDiskScan(this.scanner.listWindowsDrives().map((d) => d.path));
      lines.push(`已完成全盘极速重新扫描：共检查 **${res.scannedDirs}** 个目录，发现 **${res.candidateCount}** 个独立项目。`);
    } else if (/尚未归档|未归档|梳理.*工作|整理|发现|盘点|有哪些/.test(q)) {
      const candidates = this.db.listProjectCandidates(20);
      const suggestions =
        candidates.length > 0
          ? candidates.slice(0, 8).map((c) => this.candidateToSuggestion(c))
          : this.discoveryService.discoverHeuristic().slice(0, 5);
      for (const s of suggestions) {
        lines.push(`- **${s.name}**（${s.category}）：${s.reason}`);
        proposals.push({
          id: `off_prop_${s.id}`,
          action: 'create_drawer',
          title: `创建虚拟抽屉「${s.name}」`,
          reason: s.reason,
          riskLevel: 'low',
          drawerName: s.name,
          category: s.category,
          description: s.description,
          tags: s.tags,
          items: s.items,
        });
      }
    } else {
      const searchRes = this.searchService.searchLocal(q, 'hybrid', [], 8);
      if (searchRes.files.length > 0) {
        lines.push('**最可能相关的本地文件：**');
        for (const h of searchRes.files.slice(0, 6)) {
          lines.push(`- **${h.file.name}** — \`${h.file.path}\``);
          referencedPaths.push(h.file.path);
        }
      } else {
        lines.push(`没有在当前本地索引中找到与「${q}」直接匹配的结果。`);
      }
    }

    return this.db.saveChatMessage({
      sessionId,
      role: 'assistant',
      content: lines.join('\n'),
      referencedPaths: Array.from(new Set(referencedPaths)).slice(0, 10),
      proposals: proposals.length > 0 ? proposals : undefined,
    });
  }

  public async applyProposal(
    messageId: number,
    proposalId: string
  ): Promise<{ ok: boolean; drawer?: WorkDrawer; output?: string; message: string }> {
    const row = this.db.db
      .prepare('SELECT proposals_json FROM chat_messages WHERE id = ?')
      .get(messageId) as { proposals_json: string | null } | undefined;
    if (!row?.proposals_json) return { ok: false, message: '未找到对应建议记录' };

    const proposals = JSON.parse(row.proposals_json) as AgentProposal[];
    const target = proposals.find((p) => p.id === proposalId);
    if (!target) return { ok: false, message: '建议卡片不存在' };
    if (target.applied) return { ok: false, message: '该操作已经执行过了' };

    if (target.action === 'run_command' && target.command) {
      const res = await runPowerShellUtf8(target.command, target.cwd, 30000);
      this.db.markProposalApplied(messageId, proposalId, res.output);
      return {
        ok: res.ok,
        output: res.output,
        message: res.ok ? '命令已执行完成' : '命令执行返回错误，请查看输出详情',
      };
    }

    if (target.action === 'file_operation' && target.fileOp) {
      const res = await this.executeFileOperation(target.fileOp);
      if (res.ok) this.db.markProposalApplied(messageId, proposalId, res.output);
      return { ok: res.ok, output: res.output, message: res.output };
    }

    let drawer: WorkDrawer | null = null;
    if (target.action === 'create_drawer') {
      drawer = this.db.createDrawer({
        name: target.drawerName || target.title,
        category: target.category || '办公文档',
        description: target.description || target.reason,
        tags: target.tags ?? [],
        isAiGenerated: true,
        items: target.items,
      });
    } else if (target.action === 'add_items' && target.drawerId) {
      drawer = this.db.addItemsToDrawer(target.drawerId, target.items ?? []);
    } else if (target.action === 'update_drawer' && target.drawerId) {
      drawer = this.db.updateDrawer(target.drawerId, {
        name: target.drawerName,
        category: target.category,
        description: target.description,
        tags: target.tags,
      });
    }

    if (!drawer) return { ok: false, message: '未能执行建议，目标抽屉可能不存在' };
    this.db.markProposalApplied(messageId, proposalId);
    return { ok: true, drawer, message: `已成功应用到工作抽屉「${drawer.name}」` };
  }
}
