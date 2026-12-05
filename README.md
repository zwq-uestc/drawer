# Drawer

**English** · [简体中文](README.zh-CN.md)

Drawer is an AI-powered workspace archive for Windows. It helps you rediscover projects scattered across drives and group related files and folders into virtual drawers. Each drawer links to the original items, so they stay where they are.

[Download Drawer for Windows x64](https://github.com/zwq-uestc/drawer/releases/latest)

## Features

- **Project discovery** scans selected drives for candidate project folders. You can also index specific folders and keep the index up to date as files change. System folders, common dependency directories, and sensitive file types are excluded.
- **Virtual drawers** link files and folders across drives. Create, merge, split, and archive drawers, and spot links whose targets are missing.
- **Search** combines SQLite FTS5 keyword search for English and Chinese, local semantic search, and optional AI-assisted query expansion.
- **Project views and previews** bring together summaries, tags, a timeline, and an interactive relationship graph. Preview code, Markdown, Office documents, PDFs, and images. Open items or reveal them in File Explorer, open PowerShell in a folder, or copy a path.
- **AI assistant** can find files, group unfiled items by project, and propose new drawers for review. Connect DeepSeek, OpenAI, Kimi, Qwen, Claude, Gemini, local Ollama, or a custom OpenAI-compatible endpoint. Choose what the model receives, from metadata only to redacted or full excerpts.

## Build from source

On Windows, run these commands from the repository root.

```powershell
npm ci
npm run dev
```

Use `npm start` to build and run the desktop app. Run `npm run package:win` to create the Windows x64 installer and portable executable in `release/`.

## Documentation and license

- [Technical documentation (Chinese)](TECHNICAL.md)
- [MIT License](LICENSE)
