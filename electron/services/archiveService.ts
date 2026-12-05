import fs from 'node:fs';
import path from 'node:path';
import type { WorkDrawer } from '../../shared/types';
import { type DrawerDatabase, formatIsoDate } from '../db/database';
import {
  checkBroadArchiveFolder,
  classifyUnarchivedNoise,
  parseCsvList,
} from './archiveTriage';

export type ChosenArchiveItem = {
  filePath: string;
  displayName?: string;
  itemType?: 'file' | 'folder';
  role?: string;
};

export interface ArchiveFilesParams {
  drawer_id?: number;
  drawer_name?: string;
  new_drawer?: {
    name: string;
    category?: string;
    description?: string;
    tags?: string[];
  };
  items?: ChosenArchiveItem[];
  select?: {
    query?: string;
    ext?: string;
    file_type?: string;
    dir_prefix?: string;
    group_path?: string;
    include_noise?: boolean;
    limit?: number;
  };
  as_folders?: boolean;
  /** Move selected paths to the "none" bucket instead of a drawer. */
  to_none?: boolean;
  note?: string;
  dry_run?: boolean;
}

export interface ArchiveExecution {
  payload: Record<string, unknown>;
  summary: string;
  referencedPaths: string[];
}

/**
 * Executes one batch of virtual-drawer archiving. Only metadata is written;
 * source files are never moved, renamed or deleted.
 */
export async function executeArchiveFiles(
  db: DrawerDatabase,
  params: ArchiveFilesParams
): Promise<ArchiveExecution> {
  const existingId = params.drawer_id != null ? Number(params.drawer_id) : undefined;
  const drawerName = (params.drawer_name || '').trim();
  const newDrawer = params.new_drawer?.name?.trim() ? params.new_drawer : undefined;
  const toNone = params.to_none === true;

  if (toNone && (existingId != null || drawerName || newDrawer)) {
    throw new Error('to_none=true 表示不放入任何抽屉，不能再同时指定 drawer_id / drawer_name / new_drawer。');
  }
  if (!toNone && existingId == null && !drawerName && !newDrawer) {
    throw new Error(
      '请提供 drawer_id / drawer_name（复用已有抽屉）、new_drawer.name（新建抽屉），或设置 to_none=true（不放入任何抽屉）。'
    );
  }
  if ((existingId != null || drawerName) && newDrawer) {
    throw new Error('drawer_id/drawer_name 与 new_drawer 只能二选一。');
  }

  let existing: WorkDrawer | null = null;
  if (toNone) {
    // No drawer target: items/select are marked as "none" below.
  } else if (existingId != null) {
    existing = db.getDrawer(existingId);
    if (!existing) {
      throw new Error(`抽屉 #${existingId} 不存在，请先调用 list_drawers 查看可用抽屉。`);
    }
    if (existing.status === 'archived') {
      throw new Error(
        `抽屉 #${existing.id}「${existing.name}」已归档，默认不可见；请先在界面恢复为活动抽屉，或改用其他活动抽屉。`
      );
    }
  } else if (drawerName) {
    const needle = drawerName.toLowerCase();
    const all = db.listDrawers({ status: 'active' });
    const exact = all.find((d) => d.name.trim().toLowerCase() === needle);
    const fuzzy = exact ? [] : all.filter((d) => d.name.toLowerCase().includes(needle));
    if (exact) {
      existing = exact;
    } else if (fuzzy.length === 1) {
      existing = fuzzy[0];
    } else if (fuzzy.length > 1) {
      throw new Error(
        `名称「${drawerName}」同时匹配多个抽屉：${fuzzy
          .map((d) => `#${d.id} ${d.name}`)
          .join('、')}。请改用 drawer_id 或更精确的名称。`
      );
    } else {
      throw new Error(
        `没有找到名称匹配「${drawerName}」的活动抽屉。现有抽屉：${all
          .slice(0, 15)
          .map((d) => d.name)
          .join('、')}。如要新建，请改用 new_drawer。`
      );
    }
  }

  // Avoid creating duplicate drawers when the model repeats the same new_drawer
  // name across batches: reuse the exact-name active drawer instead.
  if (!toNone && !existing && newDrawer) {
    const sameName = db
      .listDrawers({ status: 'active' })
      .find((d) => d.name.trim().toLowerCase() === newDrawer.name.trim().toLowerCase());
    if (sameName) existing = sameName;
  }

  const maxBatch = 500;
  const explicit = Array.isArray(params.items) ? params.items : [];
  const select = params.select;
  if (explicit.length === 0 && !select) {
    throw new Error('必须提供 items（精确路径）或 select（按条件从未归档索引选文件）。');
  }
  if (explicit.length > maxBatch) {
    throw new Error(`单次最多归档 ${maxBatch} 项，请分批调用。`);
  }

  const snapshot = db.listUnarchivedFilesFiltered({ limit: 200000 }).items;
  const lowerSnapshot = snapshot.map((f) => f.path.toLowerCase());
  let chosen: ChosenArchiveItem[] = [];

  if (explicit.length > 0) {
    chosen = explicit
      .filter((it) => it && typeof it.filePath === 'string' && it.filePath.trim())
      .map((it) => ({
        filePath: path.resolve(it.filePath.trim()),
        displayName: it.displayName?.trim() || path.basename(it.filePath.trim()),
        itemType: it.itemType === 'folder' ? ('folder' as const) : ('file' as const),
        role: it.role?.trim() || 'AI 整理归档',
      }));
  } else if (select) {
    const cap = Math.min(Math.max(Number(select.limit || 300), 1), maxBatch);
    const found = db.listUnarchivedFilesFiltered({
      query: select.query,
      exts: parseCsvList(select.ext),
      fileTypes: parseCsvList(select.file_type),
      dirPrefix: select.group_path || select.dir_prefix,
      limit: 200000,
    });
    const pool = found.items.filter(
      (f) => select.include_noise || !classifyUnarchivedNoise(f).noise
    );
    chosen = pool.slice(0, cap).map((f) => ({
      filePath: f.path,
      displayName: f.name,
      itemType: 'file' as const,
      role: 'AI 整理归档',
    }));
  }

  const seen = new Set<string>();
  chosen = chosen.filter((it) => {
    const key = it.filePath.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Never trust a client-provided itemType for directories: stat every path so
  // an untyped `C:\` / `C:\Users\<name>` cannot bypass the broad-folder guard
  // and silently archive a whole drive.
  chosen = chosen.map((it) => {
    try {
      if (fs.statSync(it.filePath).isDirectory()) {
        return { ...it, itemType: 'folder' as const };
      }
    } catch {
      // Offline/unmounted paths keep the declared type.
    }
    return it;
  });

  if (chosen.length === 0) {
    throw new Error(
      '没有选中任何未归档文件（可能都已归档）。请先用 list_unarchived_files 查看当前未归档清单，再调整条件。'
    );
  }

  const hasSelectFilters = Boolean(
    select?.query?.trim() ||
      select?.ext?.trim() ||
      select?.file_type?.trim() ||
      select?.dir_prefix?.trim()
  );
  if (params.as_folders && explicit.length === 0 && select?.group_path && hasSelectFilters) {
    throw new Error(
      'select.group_path + as_folders 不能同时与 query/ext/file_type/dir_prefix 使用：整体归档分组目录会包含未匹配文件。请改用 as_folders=false 按匹配文件归档。'
    );
  }

  if (params.as_folders) {
    if (explicit.length === 0 && select?.group_path && chosen.length > 0) {
      const groupRoot = path.resolve(select.group_path);
      chosen = [
        {
          filePath: groupRoot,
          displayName: path.basename(groupRoot) || groupRoot,
          itemType: 'folder' as const,
          role: `AI 批量归档（组内 ${chosen.length} 个文件）`,
        },
      ];
    } else {
      const dirs = new Map<string, number>();
      for (const it of chosen) {
        const dir = it.itemType === 'folder' ? it.filePath : path.dirname(it.filePath);
        dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
      }
      chosen = Array.from(dirs.entries()).map(([dir, count]) => ({
        filePath: dir,
        displayName: path.basename(dir) || dir,
        itemType: 'folder' as const,
        role: `AI 批量归档（含 ${count} 个选中文件）`,
      }));
    }
  }

  const roots = db.listRoots().map((r) => r.path);
  for (const it of chosen.filter((x) => x.itemType === 'folder')) {
    const folder = path.resolve(it.filePath);
    const lowerDir = folder.toLowerCase().replace(/[\\/]+$/, '') + '\\';
    const countUnder = lowerSnapshot.filter((p) => p.startsWith(lowerDir)).length;
    const reason = checkBroadArchiveFolder(folder, {
      watchedRoots: roots,
      unarchivedCountUnderFolder: countUnder,
    });
    if (reason) {
      throw new Error(
        `不能把「${folder}」${toNone ? '整体归入 none' : '整体归档'}：${reason}。可改用 as_folders=false 按文件${toNone ? '归入 none' : '归档'}，或选择更具体的项目子目录。`
      );
    }
  }

  if (toNone) {
    if (params.dry_run) {
      return {
        payload: {
          ok: true,
          dryRun: true,
          mode: 'none',
          target: 'none（不放入抽屉）',
          itemCount: chosen.length,
          sample: chosen.slice(0, 12).map((it) => ({
            path: it.filePath,
            itemType: it.itemType || 'file',
          })),
          remainingUnarchived: db.countUnarchivedWorkFiles(),
        },
        summary: `预演：将 ${chosen.length} 项归入 none（不放入抽屉，未写入）`,
        referencedPaths: [],
      };
    }
    const workBefore = db.countUnarchivedWorkFiles();
    const marked = db.markPathsAsNoDrawer(chosen, params.note);
    const remaining = db.countUnarchivedWorkFiles();
    const coveredFiles = Math.max(0, workBefore - remaining);
    return {
      payload: {
        ok: true,
        mode: 'none',
        requested: chosen.length,
        marked,
        coveredUnarchivedFiles: coveredFiles,
        remainingUnarchived: remaining,
      },
      summary:
        coveredFiles !== marked
          ? `已归入 none（不放入任何抽屉）${marked} 项（覆盖 ${coveredFiles} 个未归档工作文件）· 剩余工作文件 ${remaining}。可在「全盘发现 → 已归入 none」恢复。`
          : `已归入 none（不放入任何抽屉）${marked} 项 · 剩余工作文件 ${remaining}。可在「全盘发现 → 已归入 none」恢复。`,
      referencedPaths: chosen.slice(0, 10).map((it) => it.filePath),
    };
  }

  const targetLabel = existing?.name || newDrawer?.name || '新抽屉';
  if (params.dry_run) {
    return {
      payload: {
        ok: true,
        dryRun: true,
        target: targetLabel,
        itemCount: chosen.length,
        sample: chosen.slice(0, 12).map((it) => ({
          path: it.filePath,
          itemType: it.itemType || 'file',
        })),
        remainingUnarchived: db.countUnarchivedWorkFiles(),
      },
      summary: `预演：将归档 ${chosen.length} 项到「${targetLabel}」（未写入）`,
      referencedPaths: [],
    };
  }

  const beforePaths = new Set((existing?.items ?? []).map((i) => i.filePath.toLowerCase()));
  const workBefore = db.countUnarchivedWorkFiles();
  let drawer: WorkDrawer | null = null;
  if (existing) {
    drawer = db.addItemsToDrawer(existing.id, chosen);
  } else {
    drawer = db.createDrawer({
      name: newDrawer!.name,
      category: newDrawer!.category?.trim() || '办公文档',
      description: newDrawer!.description?.trim() || '由 AI 助手从未归档文件中批量整理建立',
      tags: newDrawer!.tags ?? [],
      isAiGenerated: true,
      items: chosen,
    });
  }
  if (!drawer) throw new Error('写入虚拟抽屉失败，请稍后重试。');

  const afterPaths = new Set((drawer.items ?? []).map((i) => i.filePath.toLowerCase()));
  const added = Math.max(0, afterPaths.size - beforePaths.size);
  const remaining = db.countUnarchivedWorkFiles();
  const coveredFiles = Math.max(0, workBefore - remaining);
  if (added > 0) {
    db.addTimelineEvent(drawer.id, {
      eventDate: formatIsoDate(Date.now()),
      title: `AI 批量归档 ${added} 项`,
      detail:
        params.note?.trim() ||
        `从本地索引批量关联（原文件未移动，可随时移除）。本批覆盖 ${coveredFiles} 个未归档工作文件。`,
      eventType: 'ai_note',
    });
  }

  return {
    payload: {
      ok: true,
      drawer: {
        id: drawer.id,
        name: drawer.name,
        category: drawer.category,
        itemCount: drawer.itemCount,
      },
      mode: existing ? 'appended' : 'created',
      requested: chosen.length,
      added,
      coveredUnarchivedFiles: coveredFiles,
      skippedDuplicates: Math.max(0, chosen.length - added),
      remainingUnarchived: remaining,
    },
    summary:
      coveredFiles !== added
        ? `已归档 ${added} 项（覆盖 ${coveredFiles} 个未归档工作文件）→ 「${drawer.name}」 · 剩余工作文件 ${remaining}`
        : `已归档 ${added} 项 → 「${drawer.name}」 · 剩余工作文件 ${remaining}`,
    referencedPaths: chosen.slice(0, 10).map((it) => it.filePath),
  };
}
