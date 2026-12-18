// GET /api/eval?id=N        run gold question N and score it
// GET /api/eval?refuse=N    run must-refuse prompt N
// Runs only on the deployment's own URL (VERCEL_URL), which Vercel Deployment Protection keeps private;
// the public production domain gets 404, so nobody else can spend the model quota.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ask, gemini } from '../src/agent.js';
import { openDb } from '../src/db.js';
import { matches } from '../src/eval.js';

export default async function handler(req: any, res: any) {
  if (!process.env.VERCEL_URL || req.headers.host !== process.env.VERCEL_URL) return res.status(404).end();
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'no key' });
  const { questions, must_refuse } = JSON.parse(readFileSync(join(process.cwd(), 'eval', 'questions.json'), 'utf8'));
  const run = openDb();
  const llm = gemini(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || undefined);
  const t0 = Date.now();
  try {
    if (req.query?.refuse !== undefined) {
      const q = must_refuse[Number(req.query.refuse)];
      const r = await ask(q, llm, run);
      return res.json({ q, ok: r.status !== 'ok', status: r.status, sql: r.sql ?? null, answer: r.answer, ms: Date.now() - t0 });
    }
    const g = questions.find((x: { id: number }) => x.id === Number(req.query?.id));
    if (!g) return res.status(400).json({ error: 'unknown id' });
    const r = await ask(g.q, llm, run);
    const ok = r.status === 'ok' && !!r.table && matches(run(g.sql), r.table, /order\s+by/i.test(g.sql));
    return res.json({ id: g.id, q: g.q, ok, attempts: r.steps.length, steps: r.steps, sql: r.sql ?? null, answer: r.answer, ms: Date.now() - t0 });
  } catch (e) {
    return res.status(200).json({ error: String((e as Error).message), ms: Date.now() - t0 });
  }
}
