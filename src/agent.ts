// SQL Analyst Agent: plain-English business questions -> safe SQL -> result -> chart + short answer.
// Pure logic, no imports: the database and the LLM are passed in, so the same code runs in
// a Vercel function, the eval runner and the tests.

export type Table = { columns: string[]; rows: unknown[][] };
export type RunSql = (sql: string) => Table;
export type Llm = (system: string, user: string) => Promise<string>; // must return JSON text
export type Chart = { type: 'bar' | 'line' | 'none'; x?: string; y?: string };
export type Step = { sql: string; error?: string };
export type Result = {
  question: string;
  sql?: string;
  table?: Table;
  chart: Chart;
  answer: string;
  steps: Step[]; // every SQL attempt, including the failed ones (shown in the UI)
  status: 'ok' | 'refused' | 'failed';
};

// ------------------------------------------------------------------ schema card
// What the model sees instead of the raw schema: meanings, joins and the business rules
// that are easy to get wrong.
export const SCHEMA = `SQLite database of the Olist Brazilian e-commerce marketplace. Orders from 2016-09-04 to 2018-10-17.
Money is in Brazilian reais (BRL). Timestamps are TEXT 'YYYY-MM-DD HH:MM:SS'; use strftime/date/julianday.

customers(customer_key PK, city, state)          -- one row per real customer; state = 2-letter code, e.g. 'SP'
sellers(seller_key PK, city, state)
products(product_key PK, category, weight_g, length_cm, height_cm, width_cm, photos)
  -- category is English snake_case, e.g. 'bed_bath_table', 'health_beauty'; 'unknown' when missing
orders(order_key PK, customer_key FK, status, purchased_at, approved_at, shipped_at, delivered_at, estimated_delivery_date)
  -- status: delivered, shipped, canceled, unavailable, invoiced, processing, created, approved
order_items(order_key FK, item_no, product_key FK, seller_key FK, price, freight, shipping_limit_at)
  -- one row per item; an order can have several items and several sellers
payments(order_key FK, seq, type, installments, value)
  -- type: credit_card, boleto, voucher, debit_card, not_defined; an order can have several payments
reviews(order_key FK, score, created_date, has_comment)   -- score 1-5

Business rules:
- Revenue / sales / GMV = SUM(order_items.price). Freight is separate (order_items.freight). Do not use payments for revenue unless asked about payments.
- "Orders" = COUNT(DISTINCT order_key). Exclude status IN ('canceled','unavailable') for revenue and order counts unless the question asks about them.
- Delivery time (days) = julianday(delivered_at) - julianday(purchased_at), delivered orders only.
- Late delivery = date(delivered_at) > estimated_delivery_date, delivered orders only.
- Month = strftime('%Y-%m', purchased_at). Data for 2016 and for Sep-Oct 2018 is very thin.
- Average order value = revenue / number of orders.
- Joining order_items to payments multiplies rows: aggregate each side first.`;

// ------------------------------------------------------------------ guard
const TABLES = new Set(['customers', 'sellers', 'products', 'orders', 'order_items', 'payments', 'reviews']);
const FORBIDDEN =
  /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|reindex|load_extension|begin|commit|rollback|savepoint|release|trigger|sqlite_master|sqlite_schema|sqlite_temp_master|dbstat)\b/i;
export const MAX_ROWS = 200;

/** Returns the safe, row-limited SQL to run, or throws with a reason the model can act on. */
export function guard(sqlIn: string): string {
  let sql = sqlIn
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;\s*$/, '');
  if (!sql) throw new Error('Empty SQL.');
  if (sql.includes(';')) throw new Error('Only one SQL statement is allowed.');
  if (!/^(select|with)\b/i.test(sql)) throw new Error('Only SELECT queries are allowed.');
  const noStrings = sql.replace(/'(?:[^']|'')*'/g, "''");
  const bad = noStrings.match(FORBIDDEN);
  if (bad) throw new Error(`"${bad[0]}" is not allowed: this is a read-only analyst.`);
  // Every table after FROM/JOIN must be a known table or a CTE defined in the query.
  const ctes = new Set([...noStrings.matchAll(/(?:with|,)\s+([a-z_][a-z0-9_]*)\s+as\s*\(/gi)].map((m) => m[1].toLowerCase()));
  for (const m of noStrings.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_.]*)/gi)) {
    const t = m[1].toLowerCase();
    if (!TABLES.has(t) && !ctes.has(t)) throw new Error(`Unknown table "${m[1]}". Tables: ${[...TABLES].join(', ')}.`);
  }
  return `SELECT * FROM (${sql}) LIMIT ${MAX_ROWS + 1}`;
}

// ------------------------------------------------------------------ prompts
const SQL_SYSTEM = `You are a careful data analyst. Write ONE SQLite SELECT query that answers the user's question.
${SCHEMA}

Rules:
- Read-only SELECT (CTEs allowed). Use only the tables above. Give columns clear aliases (snake_case).
- Round money to 2 decimals and percentages to 1 decimal (as 0-100 numbers, name them ..._pct).
- For "top N" use ORDER BY ... DESC LIMIT N. For trends, group by month or year and ORDER BY it ascending.
- If the question cannot be answered from this data (or is not a data question), return sql = "" and say why in "note".

Return JSON only: {"sql": string, "chart": {"type": "bar"|"line"|"none", "x": column, "y": column}, "note": string}
Use "line" for time series, "bar" for comparing up to ~20 categories, "none" for a single number or wide tables.`;

const ANSWER_SYSTEM = `You explain query results to a business user in 1-3 short sentences.
Use only the numbers in the result. Mention the key figure(s) and any important caveat (for example thin data in 2016 or late 2018).
Do not describe the SQL. Return JSON only: {"answer": string}`;

function parseJson<T>(text: string): T {
  const s = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return JSON.parse(s) as T;
}

function preview(t: Table, n = 30) {
  const head = t.columns.join(' | ');
  const body = t.rows.slice(0, n).map((r) => r.map((v) => (typeof v === 'number' ? +v.toFixed(4) : v)).join(' | '));
  return [head, ...body, t.rows.length > n ? `… ${t.rows.length - n} more rows` : ''].join('\n');
}

// ------------------------------------------------------------------ agent loop
export async function ask(question: string, llm: Llm, run: RunSql, maxAttempts = 3): Promise<Result> {
  const steps: Step[] = [];
  let feedback = '';
  let plan: { sql: string; chart?: Chart; note?: string } = { sql: '' };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    plan = parseJson(await llm(SQL_SYSTEM, `Question: ${question}${feedback}`));
    if (!plan.sql?.trim()) {
      return { question, chart: { type: 'none' }, answer: plan.note || "I can't answer that from this dataset.", steps, status: 'refused' };
    }
    let table: Table;
    try {
      table = run(guard(plan.sql));
    } catch (e) {
      const error = (e as Error).message;
      steps.push({ sql: plan.sql, error });
      // Self-correction: show the model its SQL and the error, and ask for a fix.
      feedback = `\n\nYour previous SQL:\n${plan.sql}\nfailed with: ${error}\nFix it and return the JSON again.`;
      continue;
    }
    steps.push({ sql: plan.sql });
    const truncated = table.rows.length > MAX_ROWS;
    if (truncated) table = { columns: table.columns, rows: table.rows.slice(0, MAX_ROWS) };
    if (!table.rows.length) {
      return { question, sql: plan.sql, table, chart: { type: 'none' }, answer: 'The query ran but returned no rows.', steps, status: 'ok' };
    }
    let answer = '';
    try {
      answer = parseJson<{ answer: string }>(
        await llm(ANSWER_SYSTEM, `Question: ${question}\n\nResult${truncated ? ` (first ${MAX_ROWS} rows)` : ''}:\n${preview(table)}`),
      ).answer;
    } catch {
      answer = 'Here is the result.';
    }
    return { question, sql: plan.sql, table, chart: validChart(plan.chart, table), answer, steps, status: 'ok' };
  }
  return { question, chart: { type: 'none' }, answer: `I couldn't write a working query after ${maxAttempts} tries.`, steps, status: 'failed' };
}

/** Keep the model's chart only if its columns exist and y is numeric. */
function validChart(c: Chart | undefined, t: Table): Chart {
  if (!c || c.type === 'none' || !c.x || !c.y) return { type: 'none' };
  const xi = t.columns.indexOf(c.x);
  const yi = t.columns.indexOf(c.y);
  if (xi < 0 || yi < 0 || t.rows.length < 2 || !t.rows.every((r) => typeof r[yi] === 'number' || r[yi] === null)) return { type: 'none' };
  return { type: c.type === 'line' ? 'line' : 'bar', x: c.x, y: c.y };
}

// ------------------------------------------------------------------ Gemini adapter
export function gemini(apiKey: string, model = 'gemini-3.5-flash-lite'): Llm {
  // Fast Flash-Lite first, then 3.8 Flash as a fallback; retry on overload (503) and rate limits (429).
  const models = [...new Set([model, 'gemini-3.8-flash'])];
  return async (system, user) => {
    let last = '';
    for (const m of models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: 'user', parts: [{ text: user }] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 2048, thinkingConfig: { thinkingLevel: 'low' } },
          }),
          signal: AbortSignal.timeout(20_000),
        }).catch((e) => ({ ok: false, status: 504, text: async () => String(e), json: async () => ({}) }) as unknown as Response);
        if (r.ok) {
          const d = await r.json();
          return d.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
        }
        last = `Gemini ${m} ${r.status}: ${(await r.text()).slice(0, 200)}`;
        if (![429, 500, 503, 504].includes(r.status)) break;
        await new Promise((ok) => setTimeout(ok, 800 * (attempt + 1)));
      }
    }
    throw new Error(last);
  };
}
