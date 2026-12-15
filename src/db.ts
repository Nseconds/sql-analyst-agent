// Read-only SQLite access. The file is opened read-only, so even a query that slipped past
// guard() could not change data.
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import type { RunSql, Table } from './agent.js';

let db: Database.Database | undefined;

// On Vercel the function runs from the project root (data/ is bundled via vercel.json includeFiles).
function defaultPath() {
  const fromCwd = join(process.cwd(), 'data', 'olist.db');
  return existsSync(fromCwd) ? fromCwd : join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'olist.db');
}

export function openDb(path = defaultPath()): RunSql {
  db ??= new Database(path, { readonly: true, fileMustExist: true });
  return (sql: string): Table => {
    const stmt = db!.prepare(sql);
    if (!stmt.reader) throw new Error('Only queries that return rows are allowed.');
    return { columns: stmt.columns().map((c) => c.name), rows: stmt.raw(true).all() as unknown[][] };
  };
}
