import fs from 'node:fs';
import path from 'node:path';
import type { DiscoverySuggestion, IndexedFile } from '../../shared/types';
import { type DrawerDatabase, formatMonthLabel } from '../db/database';
import { classifyUnarchivedNoise } from './archiveTriage';
import { computeLocalEmbedding, cosineSimilarity } from './vector';

const CODE_PROJECT_MARKERS = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'cmakelists.txt',
  'composer.json',
  'makefile',
  'dockerfile',
  'tsconfig.json',
]);

const GENERIC_DIR_NAMES = new Set([
  'desktop', 'documents', 'downloads', 'pictures', 'videos', 'music',
  'src', 'app', 'lib', 'public', 'assets', 'images', 'img', 'docs', 'doc',
  'data', 'files', 'temp', 'tmp', 'new folder', '新建文件夹', '桌面', '文档', '下载',
  '工作', '资料', '项目', 'projects', 'code', 'work', 'workspace', 'sampleworkspace',
]);

function inferCategoryFromFiles(dirName: string, files: IndexedFile[]): string {
  const hay = `${dirName} ${files.map((f) => `${f.name} ${f.contentExcerpt.slice(0, 200)}`).join(' ')}`.toLowerCase();
  const hasCode = files.some((f) => f.fileType === 'code');
  const hasDesign = files.some((f) => f.fileType === 'design');
  const hasCommercial = /(报价|合同|客户|合作|投标|招标|商业|提案|预算|发票|invoice|proposal|contract)/i.test(hay);
  const hasOffice = files.some(
    (f) => f.fileType === 'presentation' || f.fileType === 'spreadsheet' || f.fileType === 'document'
  );

  if (hasCommercial && !hasCode) return '商业项目';
  if (hasDesign && !hasCode) return '设计创意';
  if (hasCode) return '软件开发';
  if (hasOffice) return '办公文档';
  return '办公文档';
}

function extractProjectDescription(dirPath: string, files: IndexedFile[]): string {
  // Check README.md or package.json first
  const readme = files.find((f) => /^readme(\.md|\.txt)?$/i.test(f.name));
  if (readme && readme.contentExcerpt) {
    const lines = readme.contentExcerpt
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').trim())
      .filter((l) => l.length > 6 && !l.startsWith('![') && !l.startsWith('```'));
    if (lines.length > 0) return lines.slice(0, 2).join(' — ').slice(0, 140);
  }

  const pkg = files.find((f) => f.name.toLowerCase() === 'package.json');
  if (pkg) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkg.path, 'utf8'));
      if (parsed.description) return String(parsed.description).slice(0, 140);
    } catch {
      // ignore
    }
  }

  const doc = files.find((f) => f.contentExcerpt && f.contentExcerpt.length > 20);
  if (doc) {
    return doc.contentExcerpt.replace(/\s+/g, ' ').slice(0, 120);
  }

  const exts = Array.from(new Set(files.map((f) => f.ext).filter(Boolean))).slice(0, 4);
  return `位于 ${dirPath}，包含 ${files.length} 个文件${exts.length ? `（${exts.join('、')}）` : ''}。`;
}

function guessRole(file: IndexedFile): string {
  const n = file.name.toLowerCase();
  if (file.isDir) return '项目目录';
  if (/readme|说明|文档|需求|方案|spec|prd/.test(n)) return '文档资料';
  if (/报价|预算|财务|数据|统计|清单/.test(n) || file.fileType === 'spreadsheet') return '数据/表格';
  if (/汇报|演示|ppt|宣讲|总结/.test(n) || file.fileType === 'presentation') return '演示文稿';
  if (/合同|协议|审批/.test(n)) return '合同/审批';
  if (/设计|原型|海报|ui|首页/.test(n) || file.fileType === 'design') return '设计素材';
  if (file.fileType === 'code') return '源码/脚本';
  return '相关文件';
}

function extractTopicKey(name: string): string {
  const base = path.basename(name, path.extname(name)).toLowerCase();
  // Strip version/date suffixes like v1, _2026, -final, (1), 最终版
  const cleaned = base
    .replace(/[\(\[（【][^)\]）】]*[\)\]）】]/g, '')
    .replace(/(?:^|[-_\s])(v?\d+(?:\.\d+)*|20\d{2}[-_.]?\d{0,2}[-_.]?\d{0,2}|final|draft|backup|copy|最终版?|草稿|修订版?|副本|修改版?)$/gi, '')
    .replace(/[-_.\s]+/g, ' ')
    .trim();
  return cleaned;
}

export class WorkDiscoveryService {
  constructor(private db: DrawerDatabase) {}

  public discoverHeuristic(): DiscoverySuggestion[] {
    // Use the same noise-aware unarchived source as the AI tools: toolchains and
    // build artifacts must never leak into "work project" suggestions.
    const allFiles = this.db
      .listUnarchivedFilesFiltered({ limit: 200000 })
      .items.filter((f) => !f.isDir && !classifyUnarchivedNoise(f).noise)
      .slice(0, 6000);
    if (allFiles.length === 0) return [];

    const existingDrawers = this.db.listDrawers();
    const alreadyLinkedPaths = new Set<string>();
    const alreadyLinkedFolders: string[] = [];

    for (const d of existingDrawers) {
      for (const it of d.items ?? []) {
        const lower = it.filePath.toLowerCase();
        alreadyLinkedPaths.add(lower);
        if (it.itemType === 'folder') {
          alreadyLinkedFolders.push(lower.replace(/[\\/]$/, '') + path.sep);
        }
      }
    }

    const isAlreadyArchived = (filePath: string): boolean => {
      const lower = filePath.toLowerCase();
      if (alreadyLinkedPaths.has(lower)) return true;
      return alreadyLinkedFolders.some((fld) => lower.startsWith(fld));
    };

    const unarchived = allFiles.filter((f) => !isAlreadyArchived(f.path));
    if (unarchived.length === 0) return [];

    // Group unarchived files by parent directory
    const byDir = new Map<string, IndexedFile[]>();
    for (const f of unarchived) {
      const arr = byDir.get(f.dirPath) ?? [];
      arr.push(f);
      byDir.set(f.dirPath, arr);
    }

    const suggestions: DiscoverySuggestion[] = [];
    const claimedPaths = new Set<string>();

    // Pass 1: Detect explicit project folders (code markers or structured project folders)
    for (const [dirPath, dirFiles] of byDir.entries()) {
      const dirName = path.basename(dirPath);
      const isGeneric = GENERIC_DIR_NAMES.has(dirName.toLowerCase());
      const hasCodeMarker = dirFiles.some((f) => CODE_PROJECT_MARKERS.has(f.name.toLowerCase()));
      const hasReadme = dirFiles.some((f) => /^readme/i.test(f.name));
      const hasSln = dirFiles.some((f) => f.ext === '.sln' || f.ext === '.csproj');

      if (!hasCodeMarker && !hasSln && (isGeneric || dirFiles.length < 2)) continue;

      const latestMtime = Math.max(...dirFiles.map((f) => f.mtime || 0));
      const category = inferCategoryFromFiles(dirName, dirFiles);
      const description = extractProjectDescription(dirPath, dirFiles);
      const anchorText = `${dirName} ${description} ${dirFiles.slice(0, 6).map((f) => f.name).join(' ')}`;
      const anchorVec = computeLocalEmbedding(anchorText);

      const items: DiscoverySuggestion['items'] = [
        {
          filePath: dirPath,
          displayName: dirName,
          itemType: 'folder',
          role: hasCodeMarker ? '项目源码目录' : '项目主目录',
        },
      ];

      // Include key files inside the directory (README, docs, main entrypoints)
      const keyInside = dirFiles
        .filter((f) => /readme|main|index|需求|方案|报价|汇报|合同/i.test(f.name) || f.fileType !== 'code')
        .slice(0, 3);
      for (const kf of keyInside) {
        items.push({
          filePath: kf.path,
          displayName: kf.name,
          itemType: 'file',
          role: guessRole(kf),
        });
      }

      // Cross-directory association: find scattered files in OTHER directories semantically related to this project!
      const crossMatches: Array<{ file: IndexedFile; sim: number }> = [];
      for (const candidate of unarchived) {
        if (candidate.dirPath === dirPath || claimedPaths.has(candidate.path)) continue;
        const candVec = computeLocalEmbedding(
          `${candidate.name} ${path.basename(candidate.dirPath)} ${candidate.contentExcerpt.slice(0, 1200)}`
        );
        const sim = cosineSimilarity(anchorVec, candVec);
        const dirLower = dirName.toLowerCase();
        const nameMatch = dirLower.length >= 2 && (candidate.name.toLowerCase().includes(dirLower) || candidate.contentExcerpt.toLowerCase().includes(dirLower));
        if (sim >= 0.34 || nameMatch) {
          crossMatches.push({ file: candidate, sim: nameMatch ? Math.max(sim, 0.72) : sim });
        }
      }
      crossMatches.sort((a, b) => b.sim - a.sim);
      for (const cm of crossMatches.slice(0, 4)) {
        items.push({
          filePath: cm.file.path,
          displayName: cm.file.name,
          itemType: 'file',
          role: `跨目录关联 · ${guessRole(cm.file)}`,
        });
        claimedPaths.add(cm.file.path);
      }

      for (const f of dirFiles) claimedPaths.add(f.path);

      const tags = Array.from(
        new Set(
          [
            category,
            hasCodeMarker ? '代码工程' : '',
            hasReadme ? '含说明文档' : '',
            crossMatches.length > 0 ? '跨目录关联' : '',
          ].filter(Boolean)
        )
      );

      suggestions.push({
        id: `disc_dir_${Buffer.from(dirPath).toString('base64url').slice(0, 18)}`,
        name: dirName,
        category,
        description,
        dateLabel: formatMonthLabel(latestMtime),
        tags,
        confidence: hasCodeMarker ? 0.92 : crossMatches.length > 0 ? 0.85 : 0.76,
        reason: hasCodeMarker
          ? `识别到工程特征文件，并自动关联了 ${crossMatches.length} 个跨目录相关文件`
          : `识别到聚合工作目录「${dirName}」（${dirFiles.length} 个文件）${crossMatches.length > 0 ? `，跨目录关联 ${crossMatches.length} 份资料` : ''}`,
        source: 'heuristic',
        items,
      });
    }

    // Pass 2: Cluster remaining loose scattered files across directories by topic similarity
    const remaining = unarchived.filter((f) => !claimedPaths.has(f.path));
    const topicGroups = new Map<string, IndexedFile[]>();

    for (const f of remaining) {
      const topic = extractTopicKey(f.name);
      // Extract meaningful Chinese 2-4 char phrase or English word
      const cjk = topic.match(/[\u4e00-\u9fff]{2,6}/)?.[0];
      const eng = topic.match(/[a-z]{3,16}/)?.[0];
      const key = cjk || eng || path.basename(f.dirPath).toLowerCase();
      if (!key || GENERIC_DIR_NAMES.has(key)) continue;
      const arr = topicGroups.get(key) ?? [];
      arr.push(f);
      topicGroups.set(key, arr);
    }

    // Merge semantically close topic groups
    const usedFiles = new Set<string>();
    const sortedTopics = Array.from(topicGroups.entries()).sort((a, b) => b[1].length - a[1].length);

    for (const [topicKey, groupFiles] of sortedTopics) {
      const fresh = groupFiles.filter((f) => !usedFiles.has(f.path));
      if (fresh.length === 0) continue;

      // Also pull in remaining files with high vector similarity to this topic group
      const seedVec = computeLocalEmbedding(
        fresh.map((f) => `${f.name} ${f.contentExcerpt.slice(0, 600)}`).join(' ')
      );
      const cluster = [...fresh];
      for (const cand of remaining) {
        if (usedFiles.has(cand.path) || cluster.some((x) => x.path === cand.path)) continue;
        const sim = cosineSimilarity(
          seedVec,
          computeLocalEmbedding(`${cand.name} ${cand.contentExcerpt.slice(0, 600)}`)
        );
        if (sim >= 0.42) {
          cluster.push(cand);
        }
      }

      if (cluster.length < 2 && fresh[0].fileType === 'other') continue;

      for (const f of cluster) usedFiles.add(f.path);

      const latestMtime = Math.max(...cluster.map((f) => f.mtime || 0));
      const category = inferCategoryFromFiles(topicKey, cluster);
      const distinctDirs = new Set(cluster.map((f) => f.dirPath)).size;
      const prettyName = topicKey.length <= 2 ? `${topicKey}相关工作` : topicKey;

      suggestions.push({
        id: `disc_topic_${Buffer.from(topicKey).toString('base64url').slice(0, 18)}`,
        name: prettyName,
        category,
        description: `由分散在 ${distinctDirs} 个目录中的 ${cluster.length} 个相关文件自动聚类而成。`,
        dateLabel: formatMonthLabel(latestMtime),
        tags: [category, distinctDirs > 1 ? '跨目录聚合' : '待归档资料'],
        confidence: distinctDirs > 1 ? 0.82 : 0.7,
        reason:
          distinctDirs > 1
            ? `发现分散在 ${distinctDirs} 个不同路径下的相似主题文件，建议聚合为同一虚拟抽屉`
            : `根据主题关键词「${topicKey}」聚类了 ${cluster.length} 个尚未归档的文件`,
        source: 'heuristic',
        items: cluster.slice(0, 10).map((f) => ({
          filePath: f.path,
          displayName: f.name,
          itemType: 'file',
          role: guessRole(f),
        })),
      });
    }

    suggestions.sort((a, b) => b.confidence - a.confidence);
    return suggestions.slice(0, 16);
  }
}
