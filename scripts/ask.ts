// Command line:  GEMINI_API_KEY=... npx tsx scripts/ask.ts "Top 5 categories by revenue"
import { ask, gemini } from '../src/agent.js';
import { openDb } from '../src/db.js';

const q = process.argv.slice(2).join(' ');
if (!q || !process.env.GEMINI_API_KEY) {
  console.error('usage: GEMINI_API_KEY=... npx tsx scripts/ask.ts "question"');
  process.exit(1);
}
const r = await ask(q, gemini(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL), openDb());
for (const s of r.steps) console.log(`\nSQL:\n${s.sql}${s.error ? `\n  ✗ ${s.error}` : ''}`);
if (r.table) console.table(r.table.rows.slice(0, 20).map((row) => Object.fromEntries(r.table!.columns.map((c, i) => [c, row[i]]))));
console.log(`\n${r.answer}  [${r.status}]`);
