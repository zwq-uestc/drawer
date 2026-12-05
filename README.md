# Drawer — AI 本地工作档案库（AI Workspace Drawer for Windows）

**Drawer（抽屉）** 是一个面向 Windows 的 AI 本地工作档案库软件。它以你曾经做过的每一项工作、每一个项目为中心，通过「虚拟抽屉」将散落在不同盘符与目录的相关资料聚合在一起，**默认只读，绝不移动或修改原文件**。

## 核心功能

1. **全盘工作发现**：添加授权目录，自动建立本地只读索引与实时变更监听（自动排除系统目录、`node_modules`、`.git` 及 `.env`/`.key`/`.pem` 等敏感文件），支持本地规则发现与 AI 跨目录聚类。
2. **虚拟抽屉（Virtual Drawer）**：跨盘符、跨目录关联文件与文件夹，支持新建、编辑、归档、合并、拆分、路径失效检测，原文件始终保持在原位置。
3. **混合检索 & AI 搜索**：内置 SQLite FTS5 全文检索（支持中英文）+ 本地语义向量检索 + AI 自然语言意图扩展搜索。
4. **工作档案与关系图谱**：自动/AI 生成项目简介与标签、工作时间线、跨盘符「抽屉 ↔ 文件 ↔ 目录 ↔ 磁盘」可视化关系图谱、内置文件只读预览（代码/Markdown/Word/Excel/PPT/PDF/图片/目录）。
5. **Windows 一键文件定位**：一键打开文件、在 Windows 资源管理器中定位高亮、打开目录 PowerShell 终端、复制完整路径。
6. **多模型管理 & AI 工作助手**：支持 DeepSeek、OpenAI、Kimi、通义千问、Claude、Gemini、本机 Ollama 及自定义 OpenAI 兼容接口；内置工具调用型 AI 工作助手，支持对话查文件、读取未归档工作索引（自动过滤 msys64/miniforge/node_modules 等工具链与编译噪音）、按项目分组直接批量归档到虚拟抽屉（不移动原文件），也可生成可一键审核确认的归档建议；提供严格的隐私策略（仅元数据 / 安全摘录自动脱敏 / 完整摘录）。

## 快速启动（Windows）

```powershell
# 安装依赖
npm install

# 开发模式运行
npm run dev

# 构建并启动桌面端
npm start

# 打包 Windows 安装包 (.exe / 便携版)
npm run package:win
```
