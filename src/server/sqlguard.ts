/**
 * Guard for SQL written by the agent (or stored in a pinned view).
 * The real boundary is the read-only database connection the query runs on.
 * This guard adds: one statement only, SELECT or WITH only, and no access to
 * tables holding credentials, sessions, settings or chat history.
 */

export class SqlGuardError extends Error {}

export const MAX_SQL_LENGTH = 6000;
const FORBIDDEN_NAMES = /(auth_|app_|sqlite_|pragma_)/i;
const FORBIDDEN_KEYWORDS = /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|reindex|begin|commit|rollback|savepoint|release)\b|\breplace\s+into\b/i;

/** Split SQL into code (strings blanked, comments removed) and a cleaned copy (comments removed). */
export function scanSql(sql: string): { code: string; cleaned: string } {
  let code = '', cleaned = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === '-' && d === '-') {
      while (i < n && sql[i] !== '\n') i++;
      code += ' '; cleaned += ' ';
    } else if (c === '/' && d === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) throw new SqlGuardError('Unterminated comment');
      i = end + 2;
      code += ' '; cleaned += ' ';
    } else if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new SqlGuardError('Unterminated string or quoted name');
        if (sql[j] === close) {
          if (close !== ']' && sql[j + 1] === close) { j += 2; continue; }
          break;
        }
        j++;
      }
      const lit = sql.slice(i, j + 1);
      cleaned += lit;
      // quoted identifiers stay visible to the keyword and name checks, string literals are blanked
      code += c === "'" ? "''" : ` ${lit.slice(1, -1)} `;
      i = j + 1;
    } else {
      code += c; cleaned += c;
      i++;
    }
  }
  return { code, cleaned };
}

/** Validate agent SQL and return the cleaned single statement. Throws SqlGuardError with a message the model can act on. */
export function guardSql(sql: string): string {
  if (typeof sql !== 'string' || !sql.trim()) throw new SqlGuardError('The query is empty');
  if (sql.length > MAX_SQL_LENGTH) throw new SqlGuardError(`The query is longer than ${MAX_SQL_LENGTH} characters`);
  const { code, cleaned } = scanSql(sql);
  const body = cleaned.trim().replace(/;+\s*$/, '').trim();
  const codeBody = code.trim().replace(/;+\s*$/, '').trim();
  if (codeBody.includes(';')) throw new SqlGuardError('Only one statement is allowed');
  if (!/^(select|with)\b/i.test(codeBody)) throw new SqlGuardError('Only SELECT queries are allowed');
  if (FORBIDDEN_KEYWORDS.test(codeBody)) throw new SqlGuardError('Only read-only SELECT queries are allowed');
  // names are checked on the whole text, strings included, so a quoted or concatenated name cannot slip through
  if (FORBIDDEN_NAMES.test(sql)) throw new SqlGuardError('This query refers to a table or function that is not available. Use the tables listed in the schema');
  return body;
}

export function withRowLimit(sql: string, limit: number): string {
  return `SELECT * FROM (\n${sql}\n) LIMIT ${Math.max(1, Math.floor(limit))}`;
}
