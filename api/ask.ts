// POST /api/ask  {"question": "..."}   (GET /api/ask?q=... also works)
// The Gemini key lives only in the Vercel environment variable GEMINI_API_KEY.
import { ask, gemini } from '../src/agent.js';
import { openDb } from '../src/db.js';

const hits = new Map<string, number[]>();
function limited(ip: string, max = 12, windowMs = 10 * 60_000) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > max;
}

export default async function handler(req: any, res: any) {
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body ?? {};
  const question = String(req.method === 'GET' ? req.query?.q ?? '' : body.question ?? '').trim().slice(0, 500);
  if (!question) return res.status(400).json({ error: 'Ask a question.' });

  const ip = String(req.headers['x-forwarded-for'] ?? 'unknown').split(',')[0].trim();
  if (limited(ip)) return res.status(429).json({ error: 'Too many questions. Please try again in a few minutes.' });
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: 'The demo is being set up (no model key yet).' });

  try {
    const result = await ask(question, gemini(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || undefined), openDb());
    return res.status(200).json(result);
  } catch (e) {
    console.error(e);
    const msg = String((e as Error).message);
    return res.status(/429|RESOURCE_EXHAUSTED/.test(msg) ? 429 : 502).json({
      error: /429|RESOURCE_EXHAUSTED/.test(msg) ? 'The free model quota is used up for now. Please try again later.' : 'The model is busy. Please try again.',
    });
  }
}
