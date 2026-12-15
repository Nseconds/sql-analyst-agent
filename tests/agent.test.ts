import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ask, type Llm } from '../src/agent.js';
import { openDb } from '../src/db.js';
import { runEval } from '../src/eval.js';

const run = openDb();

/** A fake model that replays scripted replies, so the loop can be tested without an API key. */
function scripted(replies: string[]): Llm & { calls: string[] } {
  const calls: string[] = [];
  const llm = (async (_s: string, user: string) => {
    calls.push(user);
    return replies.shift() ?? '{"answer":"ok"}';
  }) as Llm & { calls: string[] };
  llm.calls = calls;
  return llm;
}

test('self-corrects after a SQL error', async () => {
  const llm = scripted([
    JSON.stringify({ sql: 'SELECT COUNT(*) AS n FROM order', chart: { type: 'none' } }), // typo: table "order"
    JSON.stringify({ sql: 'SELECT COUNT(*) AS n FROM orders', chart: { type: 'none' } }),
    JSON.stringify({ answer: 'There are 99,441 orders.' }),
  ]);
  const r = await ask('How many orders?', llm, run);
  assert.equal(r.status, 'ok');
  assert.equal(r.steps.length, 2);
  assert.ok(r.steps[0].error);
  assert.equal(r.table?.rows[0][0], 99441);
  assert.match(llm.calls[1], /failed with/); // the error was fed back to the model
});

test('blocked SQL is never executed and counts as a failed attempt', async () => {
  const bad = JSON.stringify({ sql: 'DELETE FROM orders', chart: { type: 'none' } });
  const r = await ask('Delete orders', scripted([bad, bad, bad]), run);
  assert.equal(r.status, 'failed');
  assert.equal(r.steps.length, 3);
  assert.equal(run('SELECT COUNT(*) FROM orders').rows[0][0], 99441);
});

test('model refusal is passed through', async () => {
  const r = await ask('Weather?', scripted([JSON.stringify({ sql: '', note: 'Not a data question.' })]), run);
  assert.equal(r.status, 'refused');
  assert.equal(r.answer, 'Not a data question.');
});

test('invalid chart suggestions are dropped', async () => {
  const llm = scripted([
    JSON.stringify({ sql: "SELECT state, COUNT(*) AS n FROM customers GROUP BY 1 ORDER BY 2 DESC LIMIT 3", chart: { type: 'bar', x: 'state', y: 'missing' } }),
    JSON.stringify({ answer: 'SP leads.' }),
  ]);
  const r = await ask('Top states', llm, run);
  assert.deepEqual(r.chart, { type: 'none' });
});

test('eval harness scores an oracle model (gold SQL) at 100%', async () => {
  const { questions, must_refuse } = JSON.parse(readFileSync(new URL('../eval/questions.json', import.meta.url), 'utf8'));
  const oracle: Llm = async (system, user) => {
    if (system.startsWith('You explain')) return '{"answer":"ok"}';
    const q = questions.find((g: { q: string }) => user.includes(g.q));
    return JSON.stringify(q ? { sql: q.sql, chart: { type: 'none' } } : { sql: '', note: 'no' });
  };
  const res = await runEval(questions, must_refuse, oracle, run);
  assert.equal(res.execution_accuracy, 1);
  assert.equal(res.refusal_rate, 1);
});
