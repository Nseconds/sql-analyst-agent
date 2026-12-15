// Sanity check: every gold query runs and returns rows.
import { readFileSync } from 'node:fs';
import { openDb } from '../src/db.js';
const run = openDb();
const { questions } = JSON.parse(readFileSync(new URL('../eval/questions.json', import.meta.url), 'utf8'));
for (const g of questions) {
  const t = run(g.sql);
  console.log(String(g.id).padStart(2), g.q.padEnd(80).slice(0, 80), JSON.stringify(t.rows.slice(0, 2)));
}
