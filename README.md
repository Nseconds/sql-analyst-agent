# SQL Analyst Agent: ask business questions in plain English

Type a question like *"Which states have the highest late delivery rate?"*. The agent writes a SQLite query, checks it is safe, runs it on **99,441 real e-commerce orders**, fixes the query itself if it fails, then returns the table, a chart and a 1–3 sentence answer.

**Data:** the public [Olist Brazilian E-Commerce dataset](https://www.kaggle.com/datasets/olistbr/brazilian-ecommerce): orders, items, payments, reviews, customers, sellers and products, Sep 2016 to Oct 2018.
**Model:** Gemini (free tier).
**Runs on:** a Vercel serverless function with a read-only SQLite file.

```
question ─► model writes SQL (JSON) ─► guard ─► run on read-only SQLite ─► model explains result ─► answer + table + chart
                 ▲                       │ blocked / error
                 └── error fed back ◄────┘ (up to 3 attempts)
```

## What makes it safe and reliable

| Problem | What the agent does |
|---|---|
| A model could write `DELETE` or `DROP` | **Two layers.** `guard()` allows only a single `SELECT`/`WITH` statement, blocks write and admin keywords (`PRAGMA`, `ATTACH`, `sqlite_master` …) outside string literals, and allows only known tables or the query's own CTEs. The database file is also **opened read-only**, so even a missed case can't change data (there's a test for that). |
| Huge result sets | Every query is wrapped as `SELECT * FROM (…) LIMIT 201`; the agent keeps 200 rows and flags truncation. |
| Wrong SQL | The SQLite or guard error is sent back to the model with its own SQL, and the model gets 3 attempts. Every attempt (including failed ones) is shown in the UI, so the reasoning is visible. |
| Plausible but wrong numbers | The model sees a **schema card** with business rules, not just column names. It defines revenue = `SUM(price)` (not payments), excludes canceled and unavailable orders, and gives the late-delivery definition and the row-multiplication trap when joining items to payments. |
| Off-topic or impossible questions | The model returns `sql: ""` with a reason, and the UI shows that instead of making something up. |
| Bad chart suggestions | A chart is drawn only if the suggested columns exist and y is numeric. |
| Abuse of the free model quota | Per-IP rate limit, 500-character question limit. The eval endpoint answers only on the private deployment URL. |

## Evaluation

`eval/questions.json` has **25 business questions with hand-written gold SQL** (checked against the data) and **5 prompts it must refuse** (a delete, a forecast, the weather, personal data, `DROP TABLE`).

**Scoring is execution match:**
- the predicted result has the same number of rows as the gold result;
- every gold column appears in some predicted column, so column names don't matter;
- numbers must be within 0.5%;
- row order counts only when the gold SQL has `ORDER BY`.

Results from the live model: *pending the first run on the deployed demo; this section will be filled in with the measured numbers.*

The harness itself is tested: an "oracle" model that returns the gold SQL scores 100% (`tests/agent.test.ts`).

## Run it locally

```bash
npm install
npm test                                  # 22 tests: guard, read-only DB, self-correction loop, scoring
GEMINI_API_KEY=... npm run ask -- "Top 5 product categories by revenue"
npm run build-db                          # rebuild data/olist.db from the public CSVs (Python + pandas)
```

## Deploy on Vercel

Import the repo in Vercel and add the environment variable `GEMINI_API_KEY` (free key from Google AI Studio). `vercel.json` bundles `data/olist.db` with the functions. `public/index.html` is the demo page; `api/ask.ts` is the endpoint.

## Files

```
src/agent.ts       schema card, SQL guard, agent loop (self-correction), Gemini adapter (no other imports)
src/db.ts          read-only SQLite runner (better-sqlite3)
src/eval.ts        execution-match scoring
api/ask.ts         POST /api/ask (rate-limited)
api/eval.ts        GET /api/eval?id=N, private deployment URL only
public/index.html  demo UI: answer, chart (Chart.js), table, every SQL attempt
scripts/build_db.py  CSV → compact SQLite (integer keys, indexes, review text dropped)
eval/questions.json  25 gold questions + 5 must-refuse prompts
tests/             node:test suites
```

## Limits

- SQLite has no per-query timeout in `better-sqlite3`. A very expensive query is stopped only by the function's 60-second limit. The 200-row cap limits output, not work.
- One fixed dataset and one model. The schema card is written for this data, and the gold questions are mine.
- Free-tier Gemini quotas mean the demo can be briefly unavailable under load.

Code: MIT. Data: Olist, CC BY-NC-SA 4.0 (non-commercial, attribution); see `LICENSE`.
