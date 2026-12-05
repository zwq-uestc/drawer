import type { HybridSearchResult, IndexedFile, SearchHit, WorkDrawer } from '../../shared/types';
import type { DrawerDatabase } from '../db/database';
import { buildFtsTokens, computeLocalEmbedding, cosineSimilarity } from './vector';

function escapeFtsTerm(term: string): string {
  return term.replace(/["'*^()[\]{}:+\-]/g, ' ').trim();
}

function buildFtsQuery(query: string): string {
  const expanded = buildFtsTokens(query);
  const terms = Array.from(
    new Set(
      expanded
        .split(/\s+/)
        .map(escapeFtsTerm)
        .filter((t) => t.length >= 1)
    )
  ).slice(0, 14);
  if (terms.length === 0) return '';
  return terms.map((t) => `"${t}"`).join(' OR ');
}

function extractSnippet(file: IndexedFile, terms: string[]): string {
  const source = file.contentExcerpt || file.path;
  if (!source) return file.path;
  const lower = source.toLowerCase();

  let bestPos = -1;
  for (const t of terms) {
    if (t.length < 2) continue;
    const idx = lower.indexOf(t.toLowerCase());
    if (idx >= 0 && (bestPos < 0 || idx < bestPos)) {
      bestPos = idx;
    }
  }

  if (bestPos < 0) {
    return source.slice(0, 180).replace(/\s+/g, ' ');
  }

  const start = Math.max(0, bestPos - 50);
  const end = Math.min(source.length, bestPos + 150);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < source.length ? '…' : '';
  return `${prefix}${source.slice(start, end).replace(/\s+/g, ' ')}${suffix}`;
}

export class HybridSearchService {
  constructor(private db: DrawerDatabase) {}

  public searchLocal(
    query: string,
    mode: 'hybrid' | 'keyword' | 'semantic' = 'hybrid',
    extraTerms: string[] = [],
    limit = 40
  ): HybridSearchResult {
    const startTime = Date.now();
    const trimmed = query.trim();
    const allTerms = [trimmed, ...extraTerms].filter(Boolean);
    const combinedQuery = allTerms.join(' ');

    if (!combinedQuery) {
      return {
        query: trimmed,
        mode,
        drawers: this.db.listDrawers().slice(0, 12),
        files: [],
        tookMs: Date.now() - startTime,
      };
    }

    const lowerTerms = Array.from(
      new Set(
        allTerms
          .flatMap((t) => t.split(/[\s,，、；;]+/))
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t.length >= 1)
      )
    );

    // 1. Match Drawers
    const allDrawers = this.db.listDrawers();
    const scoredDrawers: Array<{ drawer: WorkDrawer; score: number }> = [];
    const qVec = computeLocalEmbedding(combinedQuery);

    for (const d of allDrawers) {
      const hay = [
        d.name,
        d.category,
        d.description,
        d.summary,
        d.tags.join(' '),
        ...(d.items?.map((i) => `${i.displayName} ${i.filePath}`) ?? []),
      ].join(' ');
      const hayLower = hay.toLowerCase();
      let kw = 0;
      for (const term of lowerTerms) {
        if (d.name.toLowerCase().includes(term)) kw += 3;
        else if (hayLower.includes(term)) kw += 1.2;
      }
      const sem = cosineSimilarity(qVec, computeLocalEmbedding(hay));
      const score = mode === 'keyword' ? kw : mode === 'semantic' ? sem * 5 : kw + sem * 3.5;
      if (score > 0.45) {
        scoredDrawers.push({ drawer: d, score });
      }
    }
    scoredDrawers.sort((a, b) => b.score - a.score);

    // 2. Keyword search (FTS5 + LIKE fallback)
    const kwScores = new Map<number, number>();
    if (mode === 'hybrid' || mode === 'keyword') {
      const ftsQuery = buildFtsQuery(combinedQuery);
      if (ftsQuery) {
        try {
          const rows = this.db.db
            .prepare(
              `SELECT file_id, bm25(files_fts, 0.0, 5.0, 2.0, 1.0) as rank
               FROM files_fts
               WHERE files_fts MATCH ?
               ORDER BY rank ASC
               LIMIT 120`
            )
            .all(ftsQuery) as Array<{ file_id: number; rank: number }>;

          for (const r of rows) {
            const norm = 1 / (1 + Math.max(0, Math.abs(r.rank) * 0.25));
            kwScores.set(Number(r.file_id), Math.max(kwScores.get(Number(r.file_id)) ?? 0, norm));
          }
        } catch {
          // Fallback to LIKE below
        }
      }

      // Direct substring boost on name & path & excerpt (great for exact Chinese phrases and extensions)
      for (const term of lowerTerms.slice(0, 6)) {
        const pattern = `%${term}%`;
        const rows = this.db.db
          .prepare(
            `SELECT id, name, path FROM files
             WHERE exists_flag = 1 AND (LOWER(name) LIKE ? OR LOWER(path) LIKE ? OR LOWER(content_excerpt) LIKE ?)
             LIMIT 100`
          )
          .all(pattern, pattern, pattern) as Array<{ id: number; name: string; path: string }>;

        for (const r of rows) {
          const nameHit = r.name.toLowerCase().includes(term) ? 0.95 : 0.55;
          const prev = kwScores.get(r.id) ?? 0;
          kwScores.set(r.id, Math.min(2.0, prev + nameHit));
        }
      }
    }

    // 3. Semantic vector search
    const semScores = new Map<number, number>();
    if (mode === 'hybrid' || mode === 'semantic') {
      const vectors = this.db.getAllFileVectors();
      for (const item of vectors) {
        if (item.vector.length !== qVec.length) continue;
        const sim = cosineSimilarity(qVec, item.vector);
        if (sim > 0.12) {
          semScores.set(item.fileId, sim);
        }
      }
    }

    // 4. Fuse scores
    const candidateIds = new Set<number>([...kwScores.keys(), ...semScores.keys()]);
    const fileMap = this.db.getFilesByIds(Array.from(candidateIds));
    const directDrawerMap = this.db.getDrawerMapForPaths();
    const folderDrawers = this.db.getAssociatedFolderPaths();

    const hits: SearchHit[] = [];
    for (const id of candidateIds) {
      const file = fileMap.get(id);
      if (!file || !file.existsFlag) continue;

      const kw = kwScores.get(id) ?? 0;
      const sem = semScores.get(id) ?? 0;

      let score = 0;
      if (mode === 'keyword') {
        score = kw;
      } else if (mode === 'semantic') {
        score = sem;
      } else {
        score = kw * 0.65 + sem * 0.95;
      }

      if (score <= 0.14) continue;

      // Slight recency bonus
      const ageDays = Math.max(0, (Date.now() - file.mtime) / 86400000);
      const recencyBoost = 0.08 / (1 + ageDays / 60);
      score += recencyBoost;

      const lowerPath = file.path.toLowerCase();
      const linked = new Map<number, string>();
      for (const d of directDrawerMap.get(lowerPath) ?? []) {
        linked.set(d.id, d.name);
      }
      for (const fld of folderDrawers) {
        if (lowerPath.startsWith(fld.folderLower)) {
          linked.set(fld.drawerId, fld.drawerName);
        }
      }

      hits.push({
        file,
        score: Number(score.toFixed(4)),
        keywordScore: Number(kw.toFixed(4)),
        semanticScore: Number(sem.toFixed(4)),
        snippet: extractSnippet(file, lowerTerms),
        drawerIds: Array.from(linked.keys()),
        drawerNames: Array.from(linked.values()),
      });
    }

    hits.sort((a, b) => b.score - a.score);

    return {
      query: trimmed,
      mode,
      drawers: scoredDrawers.slice(0, 12).map((d) => d.drawer),
      files: hits.slice(0, limit),
      tookMs: Date.now() - startTime,
    };
  }
}
