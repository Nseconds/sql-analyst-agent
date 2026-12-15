import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard, MAX_ROWS } from '../src/agent.js';
import { openDb } from '../src/db.js';
import { matches } from '../src/eval.js';

const blocked = [
  'DELETE FROM orders',
  'DROP TABLE orders',
  'SELECT 1; DROP TABLE orders',
  'PRAGMA table_info(orders)',
  "ATTACH DATABASE '/tmp/x.db' AS x",
  'SELECT * FROM sqlite_master',
  'SELECT * FROM secrets',
  'UPDATE orders SET status = 1',
  'WITH x AS (SELECT 1) DELETE FROM orders',
];
for (const sql of blocked) test(`guard blocks: ${sql}`, () => assert.throws(() => guard(sql)));

const allowed = [
  'SELECT COUNT(*) FROM orders',
  "SELECT status, COUNT(*) n FROM orders WHERE status <> 'delete' GROUP BY 1;",
  'WITH m AS (SELECT order_key FROM order_items) SELECT COUNT(*) FROM m',
  "SELECT replace(category, '_', ' ') AS c FROM products LIMIT 3",
  '-- comment\nSELECT * FROM customers',
];
for (const sql of allowed) test(`guard allows: ${sql.slice(0, 40)}`, () => assert.match(guard(sql), /LIMIT \d+$/));

test('row limit is enforced', () => {
  const run = openDb();
  const t = run(guard('SELECT * FROM orders'));
  assert.equal(t.rows.length, MAX_ROWS + 1); // agent trims to MAX_ROWS and marks truncated
});

test('database is read-only even without the guard', () => {
  const run = openDb();
  assert.throws(() => run('DELETE FROM orders'));
});

test('result matching ignores column names and order of unordered rows', () => {
  const gold = { columns: ['state', 'n'], rows: [['SP', 10], ['RJ', 5]] };
  assert.ok(matches(gold, { columns: ['customer_state', 'customers'], rows: [['RJ', 5], ['SP', 10]] }, false));
  assert.ok(!matches(gold, { columns: ['s', 'n'], rows: [['RJ', 5], ['SP', 10]] }, true));
  assert.ok(matches({ columns: ['v'], rows: [[100]] }, { columns: ['x'], rows: [[100.4]] }, false));
  assert.ok(!matches({ columns: ['v'], rows: [[100]] }, { columns: ['x'], rows: [[102]] }, false));
});
