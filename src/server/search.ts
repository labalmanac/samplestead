import { DB, all, run } from './db.js';

export function reindex(db: DB, kind: string, refId: number, title: string, body: string): void {
  run(db, 'DELETE FROM search_index WHERE kind = ? AND ref_id = ?', kind, refId);
  run(db, 'INSERT INTO search_index (kind, ref_id, title, body) VALUES (?,?,?,?)', kind, refId, title, body);
}

export interface SearchHit { kind: 'sample' | 'entry' | 'protocol'; ref_id: number; title: string; snippet: string }

/** Full-text search over samples, notebook entries and protocols. */
export function search(db: DB, q: string, limit = 20): SearchHit[] {
  const words = q.trim().split(/\s+/).filter(Boolean).slice(0, 12);
  if (!words.length) return [];
  const match = words.map((w) => `"${w.replace(/"/g, '""')}"*`).join(' ');
  try {
    return all<SearchHit>(db, `
      SELECT kind, ref_id, title, snippet(search_index, 3, '', '', ' … ', 16) snippet
      FROM search_index WHERE search_index MATCH ? ORDER BY rank LIMIT ?`, match, Math.min(limit, 100));
  } catch {
    return [];
  }
}
