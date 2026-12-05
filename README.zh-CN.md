# Drawer · AI 本地工作档案库

[English](README.md) · **简体中文**

Drawer（抽屉）是一款面向 Windows 的 AI 本地工作档案库。你可以用它找回散落在不同盘符的项目，再把相关文件和文件夹整理到虚拟抽屉里。抽屉通过路径关联资料，原文件留在原处。

[下载 Drawer Windows x64 版](https://github.com/zwq-uestc/drawer/releases/latest)

## 核心功能

- **项目发现**扫描所选磁盘，筛选候选项目文件夹。也可以为指定目录建立索引，并随文件变化自动更新。扫描会排除系统目录、常见依赖目录及敏感文件类型。
- **虚拟抽屉**可以跨盘关联文件和文件夹，支持新建、合并、拆分和归档，并能提示失效路径。
- **混合检索**结合 SQLite FTS5 中英文全文检索、本地语义搜索，以及可选的 AI 查询扩展。
- **工作档案和预览**汇总项目简介、标签、时间线和交互关系图。支持预览代码、Markdown、Office 文档、PDF 和图片，也可以打开文件、在资源管理器中定位、在指定目录打开 PowerShell 或复制路径。
- **AI 助手**可以查找文件、按项目归类未归档资料，并提出可审核的抽屉建议。支持 DeepSeek、OpenAI、Kimi、通义千问、Claude、Gemini、本机 Ollama 和自定义 OpenAI 兼容接口。可选择向模型提供的内容范围，包括仅元数据、脱敏摘录或完整摘录。

## 从源码运行

在 Windows 上进入仓库根目录，运行以下命令。

```powershell
npm ci
npm run dev
```

运行 `npm start` 可构建并启动桌面应用。运行 `npm run package:win` 可在 `release/` 中生成 Windows x64 安装版和便携版。

## 文档和许可证

- [技术文档](TECHNICAL.md)
- [MIT 许可证](LICENSE)
