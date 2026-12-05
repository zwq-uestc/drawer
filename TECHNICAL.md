# Drawer 技术文档

> 适用版本：`2.1.1`（`package.json`）
> 文档范围：进程架构、数据模型、扫描/索引、检索、AI Agent、外部会话归档、垃圾清点、安全边界、构建与二次开发。
> 本文以当前源码为准；凡涉及数量上限、阈值和评分权重的描述，均来自代码常量，不是产品文案。

---

## 1. 项目定位

Drawer（抽屉）是一个 Windows 桌面应用，用「虚拟抽屉」把散落在不同盘符、不同目录里的工作资料聚合在一起。

它有三个不可动摇的设计前提：

1. **原文件不搬家**。抽屉只保存路径关联（`drawer_items.file_path`），不复制、不移动、不重命名用户文件。
2. **默认只读**。扫描、预览、检索只读取元数据和受限长度的文本摘录；写操作只发生在 Drawer 自己的 SQLite 数据库。真正修改磁盘的行为（执行命令、写文件、删除）必须经过 AI Agent 的显式审批链。
3. **本地优先**。索引、全文检索、向量检索、会话归档、垃圾清点全部在本机完成；只有用户主动使用云端模型时才把受隐私策略约束的上下文发出去。

产品上的八个一级页面与代码模块一一对应：

| 导航 | 视图组件 | 主要后端服务 |
| --- | --- | --- |
| 工作抽屉 | `src/views/DrawersView.tsx` + `DrawerDetailPanel.tsx` | `DrawerDatabase` 抽屉 CRUD、`AIService.refreshDrawerDossier` |
| 全盘发现 | `src/views/DiscoveryView.tsx` + `FullDiskScanPanel.tsx` | `WorkspaceScanner`、`WorkDiscoveryService` |
| Agent 对话 | `src/views/AgentView.tsx` | `ExternalChatService` |
| 磁盘清点 | `src/views/CleanupView.tsx` | `JunkInventoryService` |
| 智能搜索 | `src/views/SearchView.tsx` | `HybridSearchService`、`AIService.aiSearch` |
| 关系图谱 | `src/views/GraphView.tsx` | `DrawerDatabase.getKnowledgeGraph` |
| AI 助手 | `src/views/AssistantView.tsx` | `AIService` + `piAgent.runPiAgentTurn` |
| 模型与设置 | `src/views/SettingsView.tsx` | `settings` / `ai_models` 表 |

---

## 2. 技术栈

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 桌面壳 | Electron `^40.0.0` | 单实例锁、原生对话框、回收站、`shell` 集成 |
| 渲染层 | React `19` + TypeScript `5.8` | 函数组件 + Hooks，无路由库，`App.tsx` 用 `nav` 状态切页 |
| 样式 | Tailwind CSS `3.4` | 暖灰纸张色 `#FAF9F6` / 深色 `#16171A`，琥珀色主色 |
| 图标 | `lucide-react` | — |
| 构建 | Vite `6`（渲染层）+ esbuild `0.25`（主进程） | `scripts/build-electron.mjs` |
| 打包 | electron-builder `26` | NSIS 安装版 + portable 便携版，x64 |
| 数据库 | **`node:sqlite` 的 `DatabaseSync`** | Node 22+ 内置，无原生扩展、无 better-sqlite3 编译负担 |
| 全文检索 | SQLite FTS5 | `unicode61` 分词 + 应用层中文 bigram 扩展 |
| 向量检索 | 自研 256 维哈希向量 | 无外部 embedding 依赖，纯本地 |
| 文件监听 | `chokidar` 4 | 授权目录增量索引 |
| 文档解析 | `mammoth`、`xlsx`、`pdfjs-dist`、`adm-zip` | docx / xlsx / pdf / pptx |
| Agent 内核 | `@mariozechner/pi-agent-core` + `pi-ai` | 工具调用循环、流式输出、上下文变换、重试 |
| 类型契约 | `typebox` | 工具参数 schema |

依赖刻意保持精简：没有 ORM、没有状态管理库、没有 UI 组件库、没有服务端。主进程直接操作 SQLite，渲染层只通过 `window.drawerApi` 访问能力。

---

## 3. 目录结构

```
drawer/
├─ electron/
│  ├─ main.ts                  # 应用入口：窗口、协议、IPC、生命周期、定时任务
│  ├─ preload.ts               # contextBridge 暴露类型化 DrawerApi
│  ├─ db/
│  │  └─ database.ts           # 全部 SQL、schema、迁移、聚合查询（2468 行）
│  └─ services/
│     ├─ scanner.ts            # 授权目录扫描 + 全盘候选发现 + chokidar 监听
│     ├─ extractor.ts          # 类型分类、敏感文件判定、文本抽取、密钥脱敏
│     ├─ search.ts             # FTS5 + 本地向量 + 抽屉评分的混合检索
│     ├─ vector.ts             # 分词、256 维哈希 embedding、余弦相似度、FTS token 扩展
│     ├─ ai.ts                 # 模型调用、AI 搜索/发现/档案、Agent 运行编排、会话压缩
│     ├─ piAgent.ts            # pi-agent-core 适配层：20 个工具、审批、流式事件、上下文压缩
│     ├─ agentTools.ts         # PowerShell/文件/搜索/网页等底层工具与只读命令白名单
│     ├─ discovery.ts          # 启发式项目发现与跨目录聚类
│     ├─ archiveTriage.ts      # 未归档噪音分类、目录分组、宽目录保护
│     ├─ archiveService.ts     # archive_files 事务化批量归档
│     ├─ externalChats.ts      # 8 类外部 Agent 会话发现、解析、删除
│     ├─ junkInventory.ts      # Agent 数据目录清点、可清理判定、回收站删除
│     ├─ preview.ts            # 只读预览数据构建
│     └─ sample.ts             # 演示工作区
├─ shared/
│  └─ types.ts                 # 主进程 / preload / 渲染层共享的全部类型与 DrawerApi 契约
├─ src/
│  ├─ App.tsx                  # 侧栏、全局状态、页面切换、进度事件订阅
│  ├─ views/                   # 8 个一级页面
│  └─ components/              # 抽屉表单/详情、预览弹窗、确认框、时间线、Markdown
├─ scripts/build-electron.mjs  # esbuild 主进程构建
├─ index.html                  # CSP、根节点
└─ vite.config.ts              # 127.0.0.1:5173，base './'
```

源码约 **2.12 万行** TypeScript/TSX（33 个文件），其中最大的三个文件是 `database.ts`（2468）、`ai.ts`（2410）、`piAgent.ts`（1743）。

---

## 4. 运行时架构

### 4.1 主进程 / preload / 渲染层边界

```
┌──────────────────────────── Renderer (Chromium) ────────────────────────────┐
│ React 19 · 无 Node 权限 · contextIsolation=true · nodeIntegration=false      │
│ window.drawerApi.<method>()  ← preload 暴露的唯一通道                        │
└───────────────────────────────────┬─────────────────────────────────────────┘
                                    │ ipcRenderer.invoke / ipcRenderer.on
┌───────────────────────────────────▼─────────────────────────────────────────┐
│ Main (Node 22 / Electron 40)                                                 │
│  DrawerDatabase ── WorkspaceScanner ── HybridSearchService                   │
│  WorkDiscoveryService ── AIService ── ExternalChatService ── JunkInventory   │
│  BrowserWindow · drawer-file:// 协议 · shell / dialog / clipboard            │
└───────────────────────────────────┬─────────────────────────────────────────┘
                                    │ node:sqlite / fs / child_process
                          %APPDATA%\Drawer\drawer.sqlite
```

- preload 脚本运行在渲染进程的隔离上下文中，不是独立进程；它用 `contextBridge.exposeInMainWorld('drawerApi', ...)` 暴露一个 `DrawerApi` 对象，约 60 个方法。类型定义在 `shared/types.ts`，渲染层与主进程共用同一份契约。
- 主进程与渲染层之间只有两类消息：
  - **请求/响应**：`ipcMain.handle` + `ipcRenderer.invoke`；
  - **单向推送**：`scan:progress`、`external:scanProgress`、`agent:progress`。渲染层订阅后返回取消函数，组件卸载时移除监听。
- `BrowserWindow` 关键参数：1320×860（最小 1020×680）、`autoHideMenuBar`、`backgroundColor: #FAF9F6`、`preload: dist-electron/preload.cjs`、`sandbox: false`（preload 需要 `webUtils` 读取拖入文件路径）。
- `index.html` 的 CSP 限定为 `'self' 'unsafe-inline' data: blob: drawer-file:`，图片/框架只允许本地与自定义协议。

### 4.2 自定义协议 `drawer-file://`

预览图片与 PDF 不走 `file://`，而是主进程注册的特权 scheme：

```
drawer-file://local?path=<encodeURIComponent(绝对路径)>
```

`registerProtocol()` 的处理顺序：

1. 解析 `path` 查询参数；
2. `path.resolve` 后必须 `existsSync`；
3. **MIME 白名单**：仅 `png/jpg/jpeg/gif/webp/bmp/svg/ico/pdf`，其他扩展名返回 403；
4. 读取文件并返回，`Content-Type` 由扩展名映射。

这使渲染层可以在 `<img src>` / `<iframe src>` 中安全显示本地媒体，而无需打开 `webSecurity: false`。

### 4.3 启动与关闭顺序

启动（`app.whenReady`）：

1. `app.setAppUserModelId('com.drawer.workspace')`；
2. 注册 `drawer-file` 协议；
3. `new DrawerDatabase(app.getPath('userData'))` → 建表、迁移、默认设置；
4. 依次构造 `WorkspaceScanner`、`HybridSearchService`、`WorkDiscoveryService`、`AIService`、`JunkInventoryService`、`ExternalChatService`；
5. 注册进度回调与全部 IPC；
6. 创建窗口；
7. `setTimeout(800ms)` 后 `scanner.syncWatchers()`，避免窗口出现前抢磁盘 IO；
8. `setTimeout(2200ms)` 后首次 `externalChats.scan()`，随后 `setInterval(30min)` 再扫；
9. 初始化异常时写 `userData/startup-error.log` 并弹 `dialog.showErrorBox`，然后 `app.exit(1)`。

关闭（`before-quit` / `window-all-closed`）：

- 清 30 分钟定时器；
- `scanner.cancelScan()` + `stopAllWatchers()`；
- `db.close()`（先 `wal_checkpoint(TRUNCATE)`）；
- Windows 上 1.2 秒后强制 `app.exit(0)`，防止 chokidar 句柄留下无窗口僵尸进程。

单实例：`app.requestSingleInstanceLock()` 失败直接退出；第二个实例启动时恢复并聚焦已有窗口，避免两个进程争抢 SQLite 锁。

---

## 5. 数据层

### 5.1 位置与连接参数

- 数据库：`app.getPath('userData')/drawer.sqlite`
  Windows 典型路径为 `C:\Users\<用户>\AppData\Roaming\<应用名>\drawer.sqlite`；打包安装版通常为 `Drawer`，开发态可能是 `drawer`，以 Electron 的 `app.getPath('userData')` 实际值为准。
- 连接为同步 API（`DatabaseSync`），主进程串行访问，避免并发写冲突。

初始化 PRAGMA：

| PRAGMA | 值 | 目的 |
| --- | --- | --- |
| `busy_timeout` | `5000` | Windows 文件锁等待而不是立刻抛错 |
| `foreign_keys` | `ON` | 级联删除抽屉项、会话消息 |
| `cache_size` | `-4000` | 约 4 MB 页缓存，控制内存 |
| `temp_store` | `MEMORY` | 排序/临时表走内存 |
| `journal_mode` | `WAL`，失败回退 `DELETE` | 杀毒软件锁 `-shm` 时仍可运行 |
| `synchronous` | `NORMAL` | WAL 下的性能/安全折中 |
| `auto_vacuum` | `INCREMENTAL` | 配合 `incremental_vacuum` 回收空间 |

### 5.2 表结构

共 18 张表（含 1 张 FTS5 虚拟表）。

| 表 | 主键 / 唯一约束 | 作用 |
| --- | --- | --- |
| `settings` | `key` | 单行 JSON `app_settings` |
| `watched_roots` | `id`，`path UNIQUE` | 授权目录、启用状态、最近扫描、文件数 |
| `files` | `id`，`path UNIQUE` | 本机文件/目录索引（元数据 + 摘录 + `exists_flag` + `scan_epoch`） |
| `files_fts` | FTS5 | `file_id`(UNINDEXED)、`name`、`path`、`content_tokens` |
| `file_vectors` | `file_id` | 256 维 `Float32Array` 以 BLOB 存储 + 模型名 + 维度 |
| `project_candidates` | `id`，`path UNIQUE` | 全盘扫描发现的独立项目文件夹 |
| `drawers` | `id` | 虚拟抽屉：名称、分类、简介、摘要、标签、颜色、状态、日期标签 |
| `drawer_items` | `id`，`UNIQUE(drawer_id, file_path)` | 抽屉 ↔ 路径关联，含角色、备注、显示名 |
| `drawer_timeline` | `id` | 抽屉时间线事件（created/modified/milestone/ai_note） |
| `ai_models` | `id` | 模型配置：provider、base_url、api_key、model_id、embedding_model、是否激活 |
| `chat_sessions` | `id`（UUID 文本） | AI 会话；`pi_transcript_json` 保存 pi 原生无损 transcript |
| `chat_messages` | `id` | 消息正文、thinking、parts、usage、附件、工具轨迹、引用路径、建议卡片、压缩标记 |
| `agent_memories` | `id` | 用户/Agent 写入的长期偏好记忆 |
| `no_drawer_marks` | `id`，`path_lower UNIQUE` | 显式标为「不归档」的路径（隐藏但不算抽屉） |
| `token_usage` | `id` | 每次 Agent 轮次的 token、缓存命中、耗时、轮数 |
| `external_conversations` | `id`，`source_path UNIQUE` | 外部 Agent 会话索引 |
| `drawer_conversations` | `id`，`UNIQUE(drawer_id, conversation_id)` | 抽屉 ↔ 外部会话关联 |
| `external_hidden_sources` | `source_path` | 已删除外部会话的墓碑，防止重扫复活 |

关键设计：

- `files.exists_flag` 是软删除标记。磁盘上消失的文件不立刻物理删除，便于 UI 显示「路径失效」；`compactDatabase()` 才执行 `DELETE ... WHERE exists_flag = 0` + `VACUUM`。
- `files.scan_epoch` 是每次扫描的时间戳（秒）。授权目录扫描结束后，`markStaleRootFilesByEpoch(rootId, epoch)` 把本轮没碰到的文件标记为不存在；这是「增量扫描不误删、又能在重扫后清理旧地址」的基础。
- `source_path` 既是外部会话的业务主键，也是幂等 upsert 的依据：文件格式用真实路径，数据库型 Agent 用虚拟 URI（`workbuddy://<id>`、`zcode://<id>`、`codex-thread://<id>`）。
- 所有 JSON 字段（tags、markers、parts、attachments、proposals）以 TEXT 存储，读写时集中 parse，避免 SQLite JSON1 的版本差异。

### 5.3 迁移策略

`ensureMigrations()` 用 `PRAGMA table_info(...)` 检查列是否存在，缺列才 `ALTER TABLE ADD COLUMN`，不维护版本号：

- `files.scan_epoch`
- `chat_messages.thinking_text` / `attachments_json` / `parts_json` / `usage_json` / `is_compacted`
- `chat_sessions.pi_transcript_json`

新增字段时沿用该模式：先加到 `CREATE TABLE`，再加一条 `if (!cols.some(...)) ALTER TABLE`，保证老库可平滑升级。

### 5.4 事务与空间管理

- 全盘扫描使用长事务，但每 **35 个目录** 或 **120 次写入** 提交一次，避免 WAL 无限增长和 UI 长时间无响应。
- `checkpointWal()`：`wal_checkpoint(TRUNCATE)` + `incremental_vacuum(200)`，在扫描结束、关闭、压缩后调用。
- `getFootprint()`：DB 文件 + `-wal` + `-shm` 总大小、RSS、候选数、有效文件数，用于「存储占用」卡片。
- `compactDatabase()`：清软删除行 → WAL 截断 → `VACUUM`。

### 5.5 统计口径

`getDashboardStats()` 实时聚合：

- `drawerCount`：`status != 'archived'` 的抽屉数；
- `associatedFileCount`：`COUNT(DISTINCT file_path)`，同一文件进多个抽屉只算一次；
- `indexedFileCount`：`exists_flag = 1 AND is_dir = 0`；
- `unarchivedCount`：未被任何抽屉直接/按目录关联、且未被标为 no-drawer 的文件；
- `unarchivedWorkCount` / `unarchivedNoiseCount`：经 `classifyUnarchivedNoise` 拆分后的真实工作文件与工具链噪音；
- `noDrawerCount`：显式「不归档」数量；
- `indexStatus`：`scanning` / `ready` / `idle`。

UI 不再展示「未归档总数」，只展示工作文件数与噪音数，避免把 `msys64`、`node_modules` 之类的索引量当成用户负担。

---

## 6. IPC 能力面

`preload.ts` 按领域暴露方法。完整清单以 `shared/types.ts` 的 `DrawerApi` 为准，分组如下：

| 分组 | 代表通道 | 说明 |
| --- | --- | --- |
| 统计与设置 | `stats:get`、`stats:tokenUsage`、`settings:get/update` | 仪表盘、token 统计、设置补丁式更新 |
| 存储 | `storage:footprint`、`storage:compact` | 占用查询、VACUUM |
| 盘符与授权目录 | `drives:list`、`roots:list/add/remove/toggle/scan` | 盘符容量、目录授权、增量扫描 |
| 全盘扫描 | `scan:fullDisk`、`scan:cancel`、`discovery:candidates` | 全盘候选发现与取消 |
| 抽屉 | `drawers:list/get/create/update/delete/merge/split/addItems/removeItem/pickPaths/addTimeline/refreshDossier` | 虚拟抽屉全部操作 |
| 发现 | `discovery:run`、`discovery:unarchived`、`discovery:markNoDrawer`、`discovery:accept` | 启发式/AI 发现、未归档分页、no-drawer 标记 |
| 搜索与预览 | `search:run`、`preview:file`、`graph:get` | 四种搜索模式、只读预览、图谱 |
| 系统集成 | `os:openFile`、`os:showInFolder`、`os:openTerminal`、`os:copyPath` | 打开、资源管理器定位、PowerShell、复制路径 |
| 模型 | `models:list/save/delete/setActive/test` | 多模型配置与连通性测试 |
| 会话与 Agent | `chat:*`（17 个）、`memory:*` | 会话 CRUD、同步/异步发送、附件、审批、取消、压缩、重发、重新生成、记忆、建议应用 |
| 外部会话 | `external:listAgents/scan/list/getMessages/delete/attach/detach/drawerConversations` | 8 类 Agent 归档与抽屉关联 |
| 垃圾清点 | `junk:scan`、`junk:clean` | 清点与回收站清理 |
| 演示/导出 | `workspace:seedSample`、`workspace:exportJson` | 演示数据、全量 JSON 导出 |

约定：

- 所有方法返回 Promise；错误在主进程抛出后由 `invoke` 拒绝，渲染层用 `try/catch` + 通知条展示。
- 会产生长时间任务的方法（全盘扫描、Agent 发送）先返回句柄/`{started:true}`，进度通过事件推送，避免 IPC 调用悬挂。
- `getDroppedFilePath(file)` 在 preload 内用 `webUtils.getPathForFile` 同步解析拖拽文件，不经过 IPC。

---

## 7. 扫描与索引

系统有两条独立管线，用途不同：

| | 授权目录扫描 `scanRoots` | 全盘发现 `fullDiskScan` |
| --- | --- | --- |
| 触发 | 用户添加目录、手动重扫、chokidar 变更、30 分钟外部会话定时器不影响它 | 「全盘发现」页选择盘符 |
| 目的 | 深索引，供搜索/预览/未归档使用 | 快速找出「独立项目文件夹」候选 |
| 深度 | 8 层 | 系统盘 6/7 层，其他盘 6 层 |
| 数量上限 | 每根目录 8000 个文件 | 每盘 1000 个候选、总计 4000 个候选、索引文件 20000 |
| 产出 | `files` + `files_fts` + `file_vectors` | `project_candidates` + 少量代表文件索引 |
| 失效处理 | `scan_epoch` 标记陈旧文件 | 扫描后按盘符 prune 不存在路径 |

### 7.1 授权目录深索引

`doScanRoots(targetRootId?)`：

1. 读取设置，构造小写排除目录集合；
2. 过滤 `enabled` 的根目录；
3. 迭代式 DFS（显式栈，O(深度) 内存，不用递归）；
4. 对每个条目：
   - 符号链接直接跳过；
   - 目录：排除名命中则跳过；否则 `stat`，若 mtime 未变只 `touchFileEpoch`，变化才 upsert；深度小于 8 才入栈；
   - 文件：`isSensitiveFile` 命中则跳过；计数；`indexSingleFile`；
5. 每 25 个目录 `await setImmediate` 让出事件循环；
6. 每个根目录结束调用 `markStaleRootFilesByEpoch(root.id, scanEpoch)`，再 `updateRootScanMeta`；
7. 全部结束 `checkpointWal` 并推送 `done/cancelled`。

`indexSingleFile` 的增量判定：

```
existing.existsFlag && existing.mtime === mtime && existing.size === size
  → 只更新 scan_epoch，返回 false
```

否则：`classifyFile` → `extractFileText(maxChars: 2400)` → `upsertIndexedFile`。摘录限制 2400 字符是刻意压低的：它同时进入 FTS 与向量，过大只会放大数据库和内存。

### 7.2 敏感文件与排除规则

默认排除目录（`DEFAULT_EXCLUDED_DIRS`）：

```
node_modules .git .svn .hg .next .nuxt .venv venv __pycache__
dist build out target .idea .vscode
$RECYCLE.BIN System Volume Information Windows
Program Files Program Files (x86) ProgramData AppData
```

默认敏感模式（`DEFAULT_SENSITIVE_PATTERNS`，glob 转正则、大小写不敏感）：

```
.env  .env.*  *.pem  *.key  *.p12  *.pfx  *.jks  *.kdbx
id_rsa  id_rsa.*  id_ed25519  id_ed25519.*
*secret*  *credential*  *.sqlite-wal  *.sqlite-shm
```

判定发生在三处，保证一致：扫描索引、chokidar 监听、`extractFileText` 入口。即使文件已被索引，抽取函数也会再拒绝一次。

### 7.3 全盘候选发现

`doFullDiskScan(drivePaths)` 的核心是「找独立项目、绝不嵌套」：

1. **跳过集合**：系统目录、包管理器、游戏平台、`node_modules`、虚拟环境等；再并入用户设置的排除目录；
2. **系统盘 C: 特殊处理**：
   - 顶层非系统目录各入栈（深度 6）；
   - `C:\Users\*` 每个用户目录入栈（深度 7），因此 `C:\Users\<用户>\.gemini\antigravity\scratch\...` 这类 Agent 工作区会被覆盖；
   - 其他盘从根目录入栈（深度 6）；
3. 每个目录读取条目，统计：
   - 工程标记（`.git`、`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod`、`*.sln` 等）；
   - 工作文档、设计文件、代码文件、二进制安装文件数量；
4. **排除已安装商业软件**：二进制 ≥3、代码 = 0、文档 ≤1；
5. **分类**：
   - `code_project`：非泛目录、有标记，且满足 `.git` / 标记 ≥2 / 有代码 / 有文档之一；
   - `design_folder`：非工程、非泛目录、有设计文件；
   - `doc_folder`：非工程、非设计、非泛目录、工作文档 ≥2；
   - 目录下子目录 ≥3 且文件 ≤4 视为「分类容器」，继续下钻而不是记成项目；
6. 命中候选后写入 `project_candidates`，并索引目录本身 + 最多 10 个文档 / 6 个设计 / 5 个代码文件，然后 **`continue`，不再下钻**，保证候选之间零嵌套；
7. 未命中但仍含文档/设计的目录，索引最多 30+12 个散落文件，供未归档检索；
8. 每 35 个目录/120 次写入提交事务，并周期性推送扫描进度（目录数、文件数、候选数、RSS、当前路径）；
9. 结束后对**本次扫描覆盖的盘符**执行三段 prune：
   - `pruneMissingIndexedFiles(driveLetters)`：文件已不存在 → 删除索引；
   - `pruneMissingDrawerItems(driveLetters)`：抽屉关联路径已不存在 → 删除关联；
   - `pruneMissingProjectCandidates(driveLetters)`：候选目录已不存在 → 删除候选。

只对本次扫描的盘符 prune 是关键：离线移动硬盘不会被误清。

### 7.4 实时监听

`syncWatchers()` 为每个启用且存在的根目录建立 `chokidar.watch`：

- `ignoreInitial: true`、`depth: 6`；
- `awaitWriteFinish: { stabilityThreshold: 700, pollInterval: 150 }`，避免写一半就索引；
- `ignored` 回调按路径分段匹配排除目录名，并按文件名匹配敏感模式；
- `add` / `change` → `indexSingleFile`；
- `unlink` → `markFileDeleted`；
- `error` 静默，Windows 权限错误不能拖垮应用；
- 每次 `syncWatchers` 会关闭已移除/禁用根目录的 watcher。

### 7.5 文本抽取

`extractFileText(filePath, { maxChars, maxFileSizeMb, extraSensitivePatterns })`：

| 类型 | 方式 | 限制 |
| --- | --- | --- |
| 代码 / 文本 / Markdown / 配置 | 读前 64 KB，含 NUL 字节视为二进制 | `maxChars` |
| `.docx` | `mammoth.extractRawText` | `maxChars` |
| `.xlsx` / `.xls` | `xlsx.readFile({ sheetRows: 120 })`，前 8 个 sheet 转 CSV | `maxChars` |
| `.csv` | 直接读文本 | `maxChars` |
| `.pptx` | `adm-zip` 解 `ppt/slides/slideN.xml`，正则取 `<a:t>` | `maxChars` |
| `.pdf` | `pdfjs-dist` legacy build，最多 25 页 | `maxChars` |

统一后处理：去 NUL、统一换行、压缩连续空格/空行、`trim`、截断。任何解析异常返回空串，不阻断扫描。

`redactSecrets()` 在上云前再做一层兜底：`sk-*`、`AIza*`、`ghp_*`、`api_key/password/secret/token = ...` 替换为占位符。

---

## 8. 检索

### 8.1 索引侧：FTS5 + 中文扩展

`files_fts` 使用 `unicode61` 分词器。中文没有空格，直接分词会把整句当成一个 token，因此应用层做 bigram 扩展：

```ts
buildFtsTokens(text)
// 原文 + 每个连续中文段的相邻二字组合（最多 600 个）
```

写入时 `name`、`path`、`content_tokens` 都经过扩展；查询时同样扩展，再用 `"term1" OR "term2"` 拼接，最多 14 个去重词。

### 8.2 本地向量

`vector.ts` 不调用任何 embedding API：

- 清洗文本，转小写，标点替换为空格；
- 拉丁/数字词：完整词 + 长度 4–24 时追加字符 trigram（前缀 `#`）；
- 中文段：单字 + 双字（双字权重 ×2）+ 三字；
- 词频权重 `1 + ln(count)`；
- 用 FNV-1a 做两次投影，第二次带相反符号、权重 0.5，降低哈希碰撞；
- 维度固定 **256**，最后 L2 归一化；
- 相似度用点积（已归一化即余弦）。

优点是零依赖、毫秒级、中英文都能工作；代价是语义能力弱于神经 embedding，属于「词形/字面相似」而非真正语义。

### 8.3 混合评分

`HybridSearchService.searchLocal(query, mode, extraTerms, limit=40)`：

1. **抽屉评分**：
   - 名称命中 `+3`，其他字段命中 `+1.2`；
   - 语义相似度 `sem`；
   - `keyword` 模式取 `kw`，`semantic` 取 `sem*5`，`hybrid` 取 `kw + sem*3.5`；
   - 阈值 `> 0.45`，最多 12 个。
2. **关键词**：
   - FTS5 `bm25(files_fts, 0.0, 5.0, 2.0, 1.0)`（file_id 不参与，名称权重最高），取前 120；
   - 归一化 `1 / (1 + |rank| * 0.25)`；
   - 再对前 6 个词做 `LIKE %term%` 直查（名称/路径/摘录），名称命中 `+0.95`、其他 `+0.55`，单项上限 `2.0`；
   - 这一步专门解决中文精确短语、扩展名、路径片段的召回。
3. **语义**：读取最多 3000 条向量，相似度 `> 0.12` 才进入候选。
4. **融合**：
   - `keyword`：`kw`
   - `semantic`：`sem`
   - `hybrid`：`kw*0.65 + sem*0.95`
   - 低于 `0.14` 丢弃；
   - 时间新鲜度加成 `0.08 / (1 + ageDays/60)`，最多 +0.08；
   - 关联抽屉：精确路径映射 + 目录前缀映射（文件夹进抽屉后，其中文件自动算作已归档）；
   - 生成命中片段（围绕最早出现的关键词取前后窗口），按分数降序，截断 `limit`。
5. 返回 `tookMs` 便于 UI 展示耗时。

`ai` 模式先跑本地 hybrid 取 24 条，再把抽屉、文件摘要（经隐私策略与脱敏）、必要时候选项目拼成上下文，让模型只做「总结与定位」，不允许编造路径；模型不可用时降级为本地结果并给出提示。

---

## 9. 抽屉领域模型

### 9.1 关联语义

- `drawer_items.file_path` 是唯一事实来源，`item_type` 为 `file` 或 `folder`。
- **文件夹关联是前缀语义**：文件路径以任一关联文件夹路径开头，就算已归档。这样关联一个项目目录即可覆盖其全部内容，不必逐文件添加。
- 路径比较统一转小写；Windows 大小写不敏感。
- `UNIQUE(drawer_id, file_path)` 保证重复添加幂等。
- 删除抽屉只级联删除关联与时间线，不触碰磁盘。

### 9.2 操作

| 操作 | 实现要点 |
| --- | --- |
| 新建 | 可同时带入初始 `items`；`is_ai_generated` 标记来源 |
| 更新 | 白名单字段补丁：名称、分类、简介、摘要、标签、颜色、状态、日期标签 |
| 合并 | 源抽屉的 items 并入目标（冲突忽略），标签/简介合并，在目标写一条里程碑事件；源抽屉不迁移时间线，直接删除 |
| 拆分 | 选中 item 迁到新抽屉，保留原抽屉其余内容 |
| 添加/移除 | 单条移除按 `item_id`；批量添加按路径 upsert |
| 时间线 | 手动事件 + AI 档案更新事件，按日期倒序 |
| 档案刷新 | 无模型/关闭 AI 时生成本地摘要；有模型时取前 12 项摘录生成 `description/summary/tags`，失败回退本地摘要 |

### 9.3 关系图谱

`getKnowledgeGraph()` 从数据库直接构造节点与边：

- 节点：抽屉、盘符、目录、文件；
- 边：抽屉 → 文件（带角色标签）、目录 → 文件、盘符 → 目录；
- 节点携带 `kind/category/color/path/drawerId/meta`，边去重；`GraphView` 只负责布局与交互，不在前端重新推导关系。

---

## 10. 未归档、噪音与自动归档

### 10.1 未归档口径

`listUnarchivedFilesFiltered` 先取全部 `exists_flag=1 AND is_dir=0`，再排除：

1. 被抽屉直接关联的路径；
2. 位于任一抽屉关联文件夹前缀下的路径；
3. 命中 no-drawer 标记的路径（精确路径或标记目录前缀）。

然后才应用查询、扩展名、文件类型、目录前缀过滤与排序。返回值同时给出 `allTotal` 与 `matchedTotal`，UI 可显示「筛选后 / 全部」。

### 10.2 噪音分类

`classifyUnarchivedNoise(file)` 完全基于路径，不看内容，避免误伤用户工程：

- 路径段命中：`msys64`、`mingw64`、`miniforge3`、`anaconda3`、`site-packages`、`node_modules`、`__pycache__`、`.venv`、`.git`、`.next`、`.gradle`、`.cargo`、`win-unpacked`、`WindowsApps`、`Program Files`、`AppData` 等；
- 正则命中：`cargo/registry`、`go/pkg/mod`、`rustup/toolchains`、`resources/app`、`lib/pythonX`、IDE 扩展目录、浏览器临时 profile；
- 扩展名命中：`.dll/.exe/.pdb/.pyc/.class/.jar/.whl/.msi/.sys/.so` 等构建与二进制产物；
- Windows 短路径/根目录提示。

注意：分类是「路径优先」，所以用户项目里合法的 `.h`、`.exe` 不会仅因扩展名被丢进噪音，除非它同时位于工具链路径下。

### 10.3 启发式发现

`WorkDiscoveryService.discoverHeuristic()`：

1. 取未归档、非噪音文件，最多 6000 个；
2. 按父目录分组；
3. **第一遍：显式项目目录**
   - 有工程标记文件（`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod` 等）或 `.sln/.csproj`，且不是 `Desktop/Downloads/Documents` 这类泛目录、目录内文件 ≥2；README 只用于标签与描述，不能单独触发建议；
   - 生成「目录 + 最多 3 个关键文件」的建议；
   - 用目录名 + 描述 + 前 6 个文件名构造锚向量，扫描其他目录的未归档文件，相似度 ≥0.34 或名称包含目录名则作为「跨目录关联」，最多 4 个；
   - 置信度：有工程标记 0.92；有跨目录关联 0.85；否则 0.76。
4. **第二遍：散落文件主题聚类**
   - 从文件名提取主题 key（中文 2–6 字 / 英文 3–16 字母）；
   - 同主题文件用向量继续聚合，生成「XX相关工作」类建议；
5. 已归档路径、已声明 no-drawer 的路径不会再次出现。

### 10.4 AI 发现

`AIService.discoverWithAi()`：

- 先跑启发式作为兜底；
- 把「按目录分组的结果（项目/普通目录、路径、文件数、日期、示例）」+「最近 140 个文件摘要」交给模型；
- 系统提示要求只输出严格 JSON 数组：`name/category/description/tags/reason/folderPaths/filePaths`；
- 返回后做**路径白名单校验**：只接受确实存在于未归档集合/安全分组中的路径，模型编造的路径直接丢弃；
- AI 建议优先，启发式建议去重后补位，最多 16 条。

### 10.5 `archive_files` 工具

`executeArchiveFiles(db, params)` 是 Agent 真正写抽屉的入口，约束很硬：

- 目标四选一：`drawer_id`、`drawer_name`、`new_drawer`、`to_none=true`，互斥；
- 按名称匹配时：精确优先；模糊命中多个直接报错并列出候选；零命中报错并给出前 15 个现有抽屉；
- 同名新抽屉自动复用，避免模型分批时重复建抽屉；
- 单批最多 **500** 项；
- 支持 `items` 精确路径或 `select` 条件选择（query/ext/file_type/group_path），默认排除噪音；
- 所有路径 `path.resolve` 去重；
- **每个路径都 `stat` 一次**，目录强制改为 `itemType: 'folder'`，防止客户端谎报类型绕过宽目录保护；
- 宽目录保护 `checkBroadArchiveFolder`：拒绝把盘符根、用户主目录、授权根目录、包含过多未归档文件的上级目录整体关联；
- 整个过程在数据库事务中完成，失败回滚。

---

## 11. AI 系统

### 11.1 模型配置

`ai_models` 每行是一个 OpenAI 兼容端点：

- `provider`：`openai/deepseek/kimi/qwen/claude/gemini/ollama/custom`；
- `baseUrl`、`apiKey`、`modelId`、`embeddingModel`；
- 仅一个 `is_active = 1`。

`buildPiModel()` 把配置翻译成 pi-ai 的 `Model`：

- Anthropic 原生端点走 `anthropic-messages`，上下文上限 200k，`maxTokens` 64k；
- 其他走 `openai-completions`，按模型名/提供商识别是否为推理家族（`deepseek/r1/kimi/qwen/qwq/o1/o3/o4/gpt-5/gemini/claude`），决定是否发送 reasoning 参数；
- 上下文窗口取设置值（≥8000），否则默认 **409600**；
- `compat` 明确关闭 `store`、`developer role`、strict mode，`max_tokens` 字段固定，DeepSeek 额外要求 assistant 历史带 `reasoning_content`；
- 推理强度映射：`off → undefined`、`low/medium/high` 原样、`max → xhigh`。

`testConnection()` 会请求 `/models` 或最小 chat 调用，返回可用模型列表与可读错误。

### 11.2 Agent 循环

`runPiAgentTurn()` 构造 `pi-agent-core` 的 `Agent`：

```ts
new Agent({
  initialState: { systemPrompt, model, tools, messages },
  sessionId,
  transformContext,          // 上下文压缩钩子
  toolExecution: 'parallel',
  maxRetryDelayMs: 15000,
  getApiKey: () => model.apiKey,
  streamFn: streamSimple(..., {
    reasoning: toPiReasoning(settings.reasoningEffort),
    maxRetries: 3,
    timeoutMs: 600000,
    temperature: 0.3,
  }),
  beforeToolCall,            // 审批与拦截
})
```

硬限制：

- 单次运行最多 **1000 轮**工具调用；
- 上下文达到有效窗口 **92%** 时阻止继续调工具，要求立即汇总；
- 每轮结果通过 `agent:progress` 推送 `AgentLiveState`。

### 11.3 工具清单（20 个）

| 工具 | 作用 | 审批 |
| --- | --- | --- |
| `run_command` | PowerShell（UTF-8，30s 超时） | `ask` 全部；`auto_safe` 仅非只读命令；`full_access` 不询问 |
| `read_file` | 带行号分段读文件 | 不需要 |
| `edit_file` | 精准 `old_string → new_string`，生成红绿 Diff | `full_access` 外都要审核 |
| `write_file` | 新建/覆写文件 | `full_access` 外都要审核 |
| `file_manage` | mkdir/rename/move/copy/trash | `full_access` 外都要审核 |
| `inspect_directory` | 列目录（≤200 项） | 不需要 |
| `glob_files` | 按 glob 找文件 | 不需要 |
| `grep_search` | 目录内正则搜索 | 不需要 |
| `web_search` | 联网搜索 | 不需要 |
| `fetch_url` | 抓取网页正文 | 不需要 |
| `todo_write` | 实时任务清单 | 不需要 |
| `save_memory` | 写入长期记忆 | 不需要 |
| `list_drawers` | 列出抽屉（可按分类） | 不需要 |
| `get_drawer_detail` | 抽屉详情 | 不需要 |
| `search_files` | 本地混合检索 | 不需要 |
| `list_unarchived_files` | 未归档清单（分组/文件两种视图） | 不需要 |
| `archive_files` | 批量归档到抽屉或 no-drawer | 直接写关联，不移动文件 |
| `list_project_candidates` | 按盘分页看候选 | 不需要 |
| `propose_drawer_action` | 生成待确认建议卡片 | 不执行 |
| `rescan_workspace` | 触发授权目录/全盘扫描 | 长任务，全盘模式默认禁用重复调用 |

`run_command` 的只读白名单在 `agentTools.isStrictlyReadOnlyCommand`：仅允许 `dir/ls/cat/type/findstr/git status/git log/...` 等只读前缀与管道阶段，危险 token（重定向、删除、安装、`rm`、`del`、`format` 等）一律视为非只读。会话级授权按命令作用域（如 `git status`）或 `tool:edit_file` 记录，避免一次批准放大到所有命令。

### 11.4 审批与实时状态

审批在 `beforeToolCall` 中暂停工具执行：

1. 先创建/更新工具卡片，状态 `waiting_approval`，让用户立刻看到；
2. `requestLiveApproval()` 生成 `AgentPendingApproval`，通过 `agent:progress` 推送；
3. 渲染层弹审批卡，用户选择 `deny / allow_once / allow_session`；
4. `resolveApproval()` 唤醒等待中的 Promise；
5. 拒绝时返回 `{ block: true, reason }`，模型被明确告知不要重复提交；
6. 批准后状态转 `running`，执行完写 `done/error`，并记录耗时与输出摘要。

`AgentLiveState` 是 UI 的唯一实时数据源，包含：

- `status`：running/done/error/cancelled；
- `phase`：preparing/scanning/running_tools/waiting_approval/connecting/retrying/thinking/streaming/...；
- `parts`：thinking / text / tool / todo 四类，按轮次组织；
- `steps`、`todos`、`thinkingText`、`streamText`、`usage`、`pendingApproval`。

会话结束后，`parts`、`usage`、`toolTraces`、`referencedPaths`、`proposals` 持久化到 `chat_messages`；同时把 pi 的原生 transcript 存入 `chat_sessions.pi_transcript_json`。下次打开会话时 `rehydratePiMessages()` 优先用原生 transcript，缺失时再从 `parts` 重建 assistant/toolResult 消息，保证多轮工具调用不丢上下文。

### 11.5 上下文压缩

两级机制：

1. **自动压缩（运行中）** `transformContext`
   - 有效窗口 = `max(8000, model.contextWindow || settings.contextWindowTokens || 409600)`；
   - 阈值 = `min(configuredThreshold, 85% 窗口)`；设置为 0 则关闭；
   - 保留尾部 = `min(20000, max(4000, 阈值*10%))` tokens；
   - 从后往前累计 token，找到切点；切点必须落在 `user/assistant` 边界，绝不切在 tool result 上，避免产生孤立工具结果；
   - 旧历史交给 `summarizeAgentContext` 生成结构化检查点，新消息以 `[上下文压缩摘要]` 作为 user 消息置于最前；
   - 只在新摘要成功时推进 `summarizedUpTo`，失败不会静默跳过中间消息；
   - 压缩后按「摘要 + 保留尾部」重新计量，避免每轮重复压缩。
2. **手动压缩** `compactSession(sessionId)`
   - 消息少于 4 条直接拒绝；
   - 从后往前累计到约 20,000 tokens，切点回退到最近的 user 消息，保留尾部原文；
   - 有模型时摘要失败直接报错并保留原历史，绝不用低质量兜底替换可用历史；无模型时才退化为最近 6 条消息的快照；
   - 成功后 `replaceSessionWithCompactedSummary` 把旧消息替换为摘要，保留尾部；UI 显示压缩结果与节省的 token。

摘要提示要求高信息密度、可继续执行，包含目标、已完成、关键路径、未决事项、工具结论；摘要失败时保留原历史。

### 11.6 Token 与成本观测

每次 Agent 轮次记录：

- `prompt_tokens`、`completion_tokens`、`total_tokens`；
- `cache_read_tokens`、`cache_miss_tokens`、`cache_write_tokens`；
- `rounds`、`duration_ms`、模型 id/name。

`getTokenUsageStats()` 聚合成调用次数、总 token、缓存命中率。缓存字段由 pi-ai 从提供商的 usage 归一化为 `cacheRead/cacheWrite` 后汇总；未提供的提供商记 0，不会伪造命中。

### 11.7 建议卡片与离线兜底

- `propose_drawer_action` 生成 `AgentProposal`（`create_drawer` / `add_items` / `update_drawer` / `run_command` / `file_operation`），带风险级别、原因、Diff 或命令；
- `applyProposal(messageId, proposalId)` 由用户点击触发，执行后回写 `applied` 与执行输出；
- 未配置模型时 `runOfflineAssistant()` 提供基于本地检索的规则式回答，不假装有 AI 能力。

### 11.8 全盘盘点 Agent

`startFullDiskAiAgent()` 是预置工作流：

1. 可选先对指定盘执行全盘扫描，把扫描过程作为一张 `rescan_workspace` 工具卡实时展示；
2. 扫描结束后按盘均衡抽样（每盘至少 24 个，总计约 140 个候选），Agent 项目优先、最近修改优先；
3. 把候选清单、盘符分布、筛选规则写进用户消息；
4. 明确告诉模型「扫描已完成，不要重复扫描」；
5. 模型输出建议卡片，用户确认后才建抽屉。

---

## 12. 外部 Agent 会话归档

### 12.1 支持矩阵

`ExternalChatService` 目前接入 **8 类** Agent：

| Agent | 根路径 | 格式 | 正文可读 |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/projects/<project>/*.jsonl` | `claude-jsonl` | 是 |
| Codex | `~/.codex/sessions`、`~/.codex/archived_sessions`、`~/.codex/state_5.sqlite` | `codex-jsonl` / `codex-thread-sqlite` | 部分 |
| Antigravity | `~/.gemini/antigravity*/brain/<id>/.system_generated/logs/transcript*.jsonl` | `antigravity-jsonl` | 是 |
| Gemini CLI | `~/.gemini/tmp/<project>/chats/*.json` | `gemini-json` | 是 |
| Cline | `~/.cline/tasks/<id>/api_conversation_history.json` | `cline-json` | 是 |
| Qoder | `~/.qoder*/projects/*/*.jsonl` | `claude-jsonl` | 是 |
| WorkBuddy | `~/.workbuddy/workbuddy.db` | `workbuddy-sqlite` | 否（仅本地索引） |
| ZCode | `~/.zcode/cli/db/db.sqlite` | `zcode-sqlite` | 是（message + part 表） |

### 12.2 扫描流程

`scan()` 是串行、幂等、可中断的：

1. 若已在扫描，直接返回当前统计；
2. 读取现有 `external_conversations` 到 `Map<source_path, row>`；
3. 只处理根路径存在的 Agent；
4. 每个 Agent：
   - 数据库型（Codex/WorkBuddy/ZCode）调 `databaseConversationMetas`；
   - 文件型遍历目录，收集候选；
   - 对每个候选 `stat`，若 `mtime` 与 `size` 都没变则跳过解析；
   - 解析元数据 → `upsertExternalConversation`；
   - 每 8 个推送一次进度并 `setImmediate`；
5. 结束后 prune：
   - 只清理「本次确实枚举过的 Agent」中不在 `seen` 集合的记录；
   - 若 Codex 索引读取失败，**跳过 Codex 的 prune**，避免 148 条仅索引记录被误删；
   - 根路径已不存在的 Agent，整组移除；
6. 写入本次扫描时间（不是 `MAX(scanned_at)`，无变化也要推进）；
7. 推送 `done` 与总数/新增/更新。

解析时只读文件头 512 KB + 尾 96 KB（大文件），正文读取上限 8 MB；所有解析失败都降级为 `null`，不影响其他会话。

### 12.3 Codex 的特殊模型

Codex 同时有「本地 rollout 文件」和「SQLite 线程索引」，两者不是一一对应：

- `state_5.sqlite` 的 `threads` 表提供 `id/rollout_path/title/name/first_user_message/cwd/updated_at_ms/thread_source`；
- `thread_source = guardian_review`（内部审查）与 `subagent`（子代理）不是用户发起的对话，过滤掉，但它们的 rollout 路径仍记入 `usedFiles`，防止被孤儿文件回退逻辑重新加回来；
- `rollout_path` 存在 → 解析 JSONL，可读正文，`source_format = codex-jsonl`；
- 文件不存在 → 生成 **仅索引** 记录，`source_path = codex-thread://<id>`，`source_format = codex-thread-sqlite`，正文为空；
- 另外扫描 `sessions` / `archived_sessions` 中未被索引引用的孤儿 JSONL，保留旧归档。

因此真实机器上会出现「用户可见线程数 = 可读 + 仅索引」，UI 必须拆分展示，不能把仅索引当成缺失正文的 bug。

### 12.4 删除语义

`deleteConversation(id, options, trash)` 按来源区别处理：

| 来源 | 行为 |
| --- | --- |
| 文件型（Claude/Codex JSONL/Antigravity/Gemini/Cline/Qoder） | `shell.trashItem` 移入回收站；Antigravity 额外删除 brain 目录与 `conversations/<id>.db*` |
| WorkBuddy | `UPDATE sessions SET deleted_at, updated_at`，本地软删除；不动云端 |
| ZCode | `UPDATE session SET time_deleted, time_updated` |
| Codex 仅索引 | 不删云端线程，只从 Drawer 隐藏 |
| 任意 Codex | 额外写 `external_hidden_sources`（真实路径 + `codex-thread://id`），防止重扫复活 |
| Codex 本地 rollout | 同时把 `state_5.threads` 对应行 `archived=1` |

工作文件夹删除是独立的可选项，且在删除会话前先校验：

- 必须是 `X:\` 绝对路径；
- 不能是盘符根、用户主目录、用户主目录父级、`Windows/Program Files/ProgramData`；
- 不能是任何 Agent 数据根、`WORK_ROOTS`、Drawer 程序目录，或它们的祖先；
- 不能是 `.claude/.codex/.gemini/.cline/.cursor` 内部（除非在显式工作根下）；
- 不能是 `Desktop/Documents/Downloads/...` 这类 shell 目录本身。

校验失败时直接返回错误，**不会出现「会话删了、文件夹没删」的半完成状态**。

### 12.5 抽屉关联

- `drawer_conversations` 多对多；
- `attach/detach` 幂等（`INSERT OR IGNORE` / `DELETE`）；
- 抽屉详情可列出关联会话，点击加载正文；
- 删除会话级联删除关联。

---

## 13. Agent 磁盘清点

### 13.1 清点范围

`JunkInventoryService` 以用户主目录为根，内置 **22 个 Agent 根定义**（Claude Code、Codex、Antigravity、Cursor、Windsurf、Trae、Qoder、CodeBuddy、Cline、Pi、WorkBuddy、DeepAI Code、Grok、MiniMax、OpenCode、QuickWork、ShunCode、ThinkReader、ZCode、Croli、CC Switch、Agent 工具链），并额外识别 8 个显式工作根：

```
~/.gemini/antigravity/scratch
~/.gemini/antigravity-zh/scratch
~/Documents/Codex
~/Documents/Claude
~/Documents/Qoder
~/Documents/Trae-CN
~/WorkBuddy
~/.qoderworkcn/workspace
```

真实机器上通常会有 20+ 个分组，取决于安装了哪些 Agent。

### 13.2 分类

目录名命中：

- **安全缓存**：`cache/caches/.cache/gpucache/code cache/logs/log/tmp/temp/crashdumps/crashpad/blob_storage/dawncache/shadercache/browser_sandbox/telemetry/__pycache__/.pytest_cache` 等 → `kind` 为 cache/log/temp/sandbox，`safe: true`；
- **构建产物**：`dist/build/out/target/.next/.turbo/.parcel-cache/coverage` → `safe: false`（可重建，但删除前需确认）；
- **依赖**：`node_modules` → `safe: false`；
- **空目录** → `safe: true`；
- **工作目录** → 单独分组 `agent-workspaces`，`kind: 'work'`，`safe: false`，明确提示「删除会移除实际文件」。

文件级：`.log/.tmp/.bak/.dmp/.tsbuildinfo/.crdownload/.part/Thumbs.db/.DS_Store/npm-debug.log/core.N` 等。

测量用迭代 DFS，最多 60,000 个文件 / 180,000 个条目、深度 24，超出标记截断，避免一个巨大的 `node_modules` 卡死 UI。

扫描时跳过 IDE 扩展、`plugins`、`bin`、`lib`、`site-packages`、`.git` 等，不把 Agent 自身安装目录算成垃圾。

### 13.3 清理保护

`clean(paths, trash)`：

1. 路径去重、按长度排序、去掉已被父路径覆盖的子路径；
2. 每个目标过 `isCleanable`：
   - 不能是 Drawer 程序目录或其祖先；
   - 必须在用户主目录内，且不等于主目录；
   - 不能是符号链接；
   - 不能是 Agent 根数据目录本身；
   - 不能是对话存储或 `.sandbox/.sandbox-bin`；
   - 目录：必须在 Agent 根下且命中垃圾目录名，或在工作根下，或 Agent 根下的空目录；
   - 文件：必须命中垃圾文件正则，且位于 Agent 根下或主目录顶层；
3. 通过后 `measurePath` 计算释放量，`shell.trashItem` 移入回收站；
4. 返回 `{ok, cleaned, freedBytes, errors[]}`，单个失败不阻断其余项。

原则：**只进回收站，不永久删除；宁可少清，不可误删。**

---

## 14. 预览与 Windows 集成

### 14.1 预览类型

`getFilePreview()` 返回 `FilePreviewData`：

- `text`：代码/文本/Markdown，截断读取；
- `image`：通过 `drawer-file://` 返回 URL；
- `pdf`：`drawer-file://` + iframe；
- `directory`：最多 150 个条目，目录优先、名称排序；
- `unsupported`：二进制/未知；
- 文件不存在时 `exists: false` 并附带可读错误，UI 显示「可能已移动或位于离线磁盘」。

敏感文件在预览入口同样被拒绝。

### 14.2 系统操作

| IPC | 实现 |
| --- | --- |
| `os:openFile` | `shell.openPath`，返回错误字符串 |
| `os:showInFolder` | `shell.showItemInFolder`，目录则直接打开 |
| `os:openTerminal` | `cmd.exe /c start powershell.exe -NoExit`，在目标目录打开 PowerShell 窗口 |
| `os:copyPath` | `clipboard.writeText` |

这些操作只读或只打开，不修改文件内容。

---

## 15. 隐私与安全边界

### 15.1 进程隔离

- `contextIsolation: true`、`nodeIntegration: false`；
- 渲染层拿不到 `require`/`fs`，只能调用白名单 API；
- CSP 禁止远程脚本与任意框架；媒体仅本地协议；
- `drawer-file://` 有 MIME 白名单与存在性检查，不提供任意文件读取。

### 15.2 数据出站

只有以下路径会把内容发到网络：

1. 用户主动发起的 AI 搜索/发现/档案/助手对话；
2. Agent 调用 `web_search` / `fetch_url`；
3. 模型连通性测试。

发送前统一经过 `sanitizeSnippetForCloud()`：

- `metadata_only`：只发文件名与路径，摘录替换为固定占位符；
- `snippet`：脱敏后截断到 `maxSnippetChars`（默认 1200）；
- `full_excerpt`：脱敏后截断到至少 3200 字符。

`redactSecrets()` 覆盖常见 API Key、密码、token 形态。扫描阶段敏感文件根本不入索引，因此不会进入检索上下文。

### 15.3 写操作

- 抽屉、会话、设置只写 Drawer 自己的 SQLite；
- 清点清理只进回收站；
- Agent 的 `run_command`、`edit_file`、`write_file`、`file_manage` 受权限模式与审批双重约束；
- `edit_file` 必须匹配 `old_string`，且生成 Diff 后才允许写；
- `archive_files` 不移动文件，只写关联；
- 删除外部会话前先做工作目录安全校验。

### 15.4 已知边界

- `ai_models.api_key` 以明文存储在本地 SQLite 中。这是桌面单用户工具的常见取舍，但意味着任何能读取 `%APPDATA%\Drawer\drawer.sqlite` 的进程都能拿到密钥。生产环境如需更强保护，应接入 Windows DPAPI（`safeStorage`）。
- `sandbox: false` 是为了 preload 使用 `webUtils`；渲染层仍受 `contextIsolation` 与 CSP 保护。
- 本地向量是哈希词形向量，不等同于神经语义模型；跨语言、同义改写召回有限。
- 全盘扫描有硬上限，超大磁盘（数十万目录）不会全量索引，只保证候选质量与响应速度。

---

## 16. 构建、运行与打包

### 16.1 脚本

```bash
npm install
npm run dev        # 构建主进程 + Vite(127.0.0.1:5173) + Electron
npm start          # 生产构建后启动
npm run typecheck  # 渲染层 + 主进程两套 tsconfig 全量类型检查
npm run build      # vite build + esbuild 主进程
npm run package:win
```

`dev` 的实际链路：

1. `build:electron` 先产出 `dist-electron/main.cjs`、`preload.cjs`；
2. `concurrently` 同时启动 Vite 与 `wait-on http://127.0.0.1:5173`；
3. 就绪后 `cross-env VITE_DEV_SERVER_URL=... electron .`；
4. 主进程检测到该环境变量就 `loadURL`，否则 `loadFile('../dist/index.html')`。

### 16.2 主进程构建

`scripts/build-electron.mjs`：

- `platform: node`、`target: node22`、`format: cjs`、`sourcemap: true`；
- `bundle: true`，但以下保持 external：
  - `electron`、`node:sqlite`（运行时内置）；
  - `@opentelemetry/api`（pi-agent-core 的可选依赖）；
  - `chokidar`、`adm-zip`、`mammoth`、`xlsx`、`pdfjs-dist`（含 legacy 入口）。
- 产物：`main.cjs`、`preload.cjs`，再写一个 `main.js` 做 `require('./main.cjs')` 引导，兼容 `package.json.main`。

### 16.3 渲染层构建

- `base: './'`，保证 `file://` 加载时资源相对路径正确；
- 别名 `@ → src`、`@shared → shared`；
- 输出 `dist/`，`emptyOutDir: true`；
- 开发服务器固定 `127.0.0.1:5173`、`strictPort`。

### 16.4 打包

`electron-builder` 配置：

- `appId: com.drawer.workspace`，`productName: Drawer`；
- 只打包 `dist/**/*`、`dist-electron/**/*`、`package.json`；
- Windows x64 双目标：
  - `nsis`：`Drawer-Setup-2.1.1-win-x64.exe`，非一键安装、可选目录、创建桌面/开始菜单快捷方式；
  - `portable`：`Drawer-Portable-2.1.1-win-x64.exe`；
- 输出目录 `release/`。

---

## 17. 性能设计

| 场景 | 手段 |
| --- | --- |
| 大目录扫描 | 迭代 DFS、显式栈、深度/数量上限、`setImmediate` 周期性让出 |
| SQLite 写入 | 批量事务（35 目录 / 120 写）、WAL、`synchronous=NORMAL`、`temp_store=MEMORY` |
| 重复扫描 | mtime + size 短路；`scan_epoch` 只更新触碰行 |
| 全文检索 | FTS5 + bm25 + 前 120 条；LIKE 仅前 6 词 |
| 向量检索 | 256 维、最多 3000 条、阈值预筛 |
| 大文件 | 摘录 2400 字符；PDF 25 页；xlsx 120 行/8 sheet；pptx 逐页截断 |
| 大对话文件 | 头 512 KB + 尾 96 KB；正文上限 8 MB |
| 垃圾测量 | 60k 文件 / 180k 条目 / 深度 24 上限 |
| UI 响应 | 长任务先返回句柄，进度事件节流（约 160–180ms） |
| 内存 | `cache_size ≈ 4MB`；全盘索引上限 20k 文件 |

---

## 18. 二次开发指南

### 18.1 新增一个外部 Agent 适配器

1. 在 `externalChats.discoverAgentRoots()` 加 `{id, name, description, roots}`；
2. 若是文件型：
   - 在 `scan()` 的候选收集分支加目录遍历规则；
   - 写 `parseXxxMeta(def, filePath, st)`，返回 `ParsedMeta`；
   - 在 `readMessages()` 加对应 `parseXxxMessages(raw)`；
   - `sourceFormat` 用新字符串，`source_path` 用真实文件路径。
3. 若是 SQLite 型：
   - 在 `databaseConversationMetas()` 分发；
   - 用 `openReadOnlyDatabase`，**只读**打开；
   - `source_path` 用虚拟 URI，`source_format` 标记 `*-sqlite`；
   - 在 `readMessages()` 实现查询；
   - 在 `deleteConversation()` 的软删除分支实现 `deleted_at/time_deleted` 更新，并在 `sourcesForConversation()` 返回空数组。
4. 若正文不可读，`readMessages` 返回 `[]`，UI 显示「仅索引」，`getExternalAgentCounts()` 会自动把它计入 `indexOnlyCount`（前提是 `source_format` 在统计 SQL 的名单里，需要同步修改）。
5. 删除时若需要防复活，写 `external_hidden_sources`。
6. 更新 `shared/types.ts` 的 `ExternalAgentSummary` 仅在有新统计维度时才需要动。

### 18.2 新增 Agent 工具

1. 在 `piAgent.ts` 的 `tools` 数组追加 `{name, description, parameters: Type.Object(...), execute}`；
2. 若涉及写操作，在 `beforeToolCall` 增加审批分支（参考 `write_file`）；
3. 在 `formatToolLabel()` 增加人类可读标签；
4. 若需要 live 状态，更新 `toolPart.summary/output/diff`；
5. 在 `ai.ts` 的 system prompt 中补充使用说明，避免模型不知道该工具；
6. 若工具会返回路径，加入 `referencedPaths` 以便 UI 高亮。

### 18.3 新增数据表 / 字段

1. 在 `initSchema()` 的 `CREATE TABLE` 中加表；
2. 在 `ensureMigrations()` 对既有库加列（`PRAGMA table_info` 检查）；
3. 在 `shared/types.ts` 加接口；
4. 在 `DrawerDatabase` 加映射函数与 CRUD；
5. 在 `preload.ts` + `main.ts` 注册 IPC；
6. 若涉及级联，显式写 `ON DELETE CASCADE` 或手动删除。

### 18.4 约定

- 路径统一 `path.resolve`，比较统一小写；
- 所有用户可控字符串在进入 SQL 时用参数绑定，不拼字符串；
- 长任务要可取消、可重入、有进度；
- 解析失败返回空值而不是抛到 UI；
- 任何删除都优先回收站/软删除；
- 主进程不要引入浏览器 API，渲染层不要引入 Node API；
- 新增依赖前先确认能否用现有库或 `node:` 内置模块解决。

---

## 19. 验证清单

发布前建议至少执行：

```bash
npm run typecheck
npm run build
npm run package:win
```

手工验收重点：

1. 添加一个授权目录 → 扫描 → 搜索中英文关键词均能命中；
2. 移动/删除一个已索引文件 → 重扫 → 旧地址从索引与抽屉关联中消失；
3. 全盘扫描 C/D/E → 候选项目不嵌套、无 `node_modules`/安装目录；
4. 抽屉合并/拆分/移除关联 → 原文件位置不变；
5. 未归档页 → 噪音数与工作文件数分离；标记 no-drawer 后不再出现；
6. AI 助手三种权限模式：只读命令自动执行、写操作弹审批、拒绝后不重复；
7. 断网/错误 Key → 搜索降级为本地结果，不崩溃；
8. Agent 对话页 8 类 Agent 均可扫描；Codex 显示「可读 + 仅索引」；
9. 删除一条 Codex 仅索引记录 → 重扫不复活；删除本地 rollout → 进回收站且 `state_5.threads.archived=1`；
10. 磁盘清点 → 清理只进回收站，Agent 根目录与 Drawer 程序目录不可选；
11. 预览图片/PDF/Word/Excel/PPT → 正常显示，敏感文件被拒绝；
12. 关系图谱节点与抽屉关联一致。

---

## 20. 术语表

| 术语 | 含义 |
| --- | --- |
| 抽屉 / Drawer | 虚拟工作档案，保存路径关联，不移动文件 |
| 授权目录 / Watched Root | 用户显式添加、允许深度索引的目录 |
| 候选项目 / Project Candidate | 全盘扫描识别出的独立项目文件夹 |
| 未归档 / Unarchived | 未被任何抽屉直接或按目录关联、且未标记 no-drawer 的索引文件 |
| 噪音 / Noise | 工具链、依赖、构建产物、系统目录等不值得归档的文件 |
| 仅索引 / Index-only | 外部 Agent 有会话元数据但本机没有可读正文 |
| 墓碑 / Hidden Source | 已删除外部会话的 `source_path` 记录，防止重扫复活 |
| 上下文压缩 / Compaction | 超过阈值后把旧历史总结成检查点，保留最近消息 |
| 审批 / Approval | Agent 执行命令或写文件前的用户确认 |
| 建议卡片 / Proposal | Agent 生成、需用户点击才执行的抽屉/文件操作 |
