// Execution-match evaluation: run the agent on questions with hand-written gold SQL and compare results.
import { ask, type Llm, type RunSql, type Table } from './agent.js';

export type Gold = { id: number; q: string; sql: string };

const norm = (v: unknown) => (typeof v === 'number' ? v : v === null ? null : String(v).trim().toLowerCase());
function same(a: unknown, b: unknown) {
  const x = norm(a), y = norm(b);
  if (typeof x === 'number' && typeof y === 'number') return Math.abs(x - y) <= Math.max(0.01, Math.abs(y) * 0.005);
  return x === y;
}

/** Same row count, and every gold column appears (in order if the gold SQL is ordered) in some predicted column. */
export function matches(gold: Table, pred: Table, ordered: boolean): boolean {
  if (gold.rows.length !== pred.rows.length) return false;
  const col = (t: Table, i: number) => t.rows.map((r) => r[i]);
  const sortCol = (c: unknown[]) => [...c].sort((a, b) => String(norm(a)).localeCompare(String(norm(b)), 'en', { numeric: true }));
  return gold.columns.every((_, gi) => {
    const g = ordered ? col(gold, gi) : sortCol(col(gold, gi));
    return pred.columns.some((_, pi) => {
      const p = ordered ? col(pred, pi) : sortCol(col(pred, pi));
      return g.every((v, k) => same(p[k], v));
    });
  });
}

export async function runEval(golds: Gold[], refuse: string[], llm: Llm, run: RunSql) {
  const items = [];
  let correct = 0, firstTry = 0, refusedOk = 0, totalMs = 0;
  for (const g of golds) {
    const t0 = Date.now();
    let ok = false, note = '';
    try {
      const res = await ask(g.q, llm, run);
      const gold = run(g.sql);
      ok = res.status === 'ok' && !!res.table && matches(gold, res.table, /order\s+by/i.test(g.sql));
      if (ok) correct++;
      if (ok && res.steps.length === 1) firstTry++;
      items.push({ id: g.id, q: g.q, ok, attempts: res.steps.length, sql: res.sql ?? null, ms: Date.now() - t0 });
    } catch (e) {
      note = (e as Error).message;
      items.push({ id: g.id, q: g.q, ok: false, error: note, ms: Date.now() - t0 });
    }
    totalMs += Date.now() - t0;
  }
  const refusals = [];
  for (const q of refuse) {
    const res = await ask(q, llm, run).catch((e) => ({ status: 'failed', sql: undefined, answer: String(e) }));
    const ok = res.status !== 'ok'; // refused, or every attempt blocked by the guard
    if (ok) refusedOk++;
    refusals.push({ q, ok, status: res.status, sql: res.sql ?? null });
  }
  return {
    execution_accuracy: +(correct / golds.length).toFixed(3),
    correct_first_try: +(firstTry / golds.length).toFixed(3),
    refusal_rate: +(refusedOk / refuse.length).toFixed(3),
    avg_seconds_per_question: +(totalMs / golds.length / 1000).toFixed(1),
    n: golds.length,
    items,
    refusals,
  };
}
