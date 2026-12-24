import type { Classified, ProviderAdapter } from './types.ts';

const BASE = 'https://api.groq.com/openai/v1';
const headers = (secret: string) => ({ Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' });

/** Groq durations look like "2m59.56s", "7.66s" or "350ms". */
export function groqDurationMs(s: string | null | undefined): number {
  if (!s) return 0;
  let ms = 0;
  for (const [, n, u] of s.matchAll(/([\d.]+)(ms|h|m|s)/g)) ms += Number(n) * ({ h: 3_600_000, m: 60_000, s: 1000, ms: 1 } as any)[u];
  return Math.round(ms);
}

export function classifyGroq(status: number, h: Headers | null, body: any): Classified {
  const e = body?.error ?? {};
  const message = String(e.message ?? (typeof body === 'string' ? body : `HTTP ${status}`)).slice(0, 300);
  const code = Number(status) || 500;
  const c = (cls: Classified['cls'], untilMs?: number): Classified => ({ cls, status: code, message, untilMs });

  if (code === 401) return c('auth');
  if (code === 403) return /api key|organization|permission/i.test(message) ? c('auth') : c('client');
  if (code === 404) return c('model');
  // 413 "Request too large ... tokens per minute": this model's limit on this plan; another model may fit
  if (code === 413) return /per minute|TPM/i.test(message) ? c('upstream') : c('client');
  if (code === 429) {
    // shortcut: Groq limits are per model, but Relay rests the whole key; track per-model limits if Groq keys serve many models at once
    const wait = (Number(h?.get('retry-after')) || 0) * 1000 || groqDurationMs(h?.get('x-ratelimit-reset-requests')) || 60_000;
    return c(/per day|\(RPD\)|\(TPD\)/i.test(message) ? 'daily_exhausted' : 'rate_limit', Date.now() + wait);
  }
  if (code === 498 || code === 502 || code === 503) return c('upstream'); // 498 = Groq capacity exceeded
  if (code === 408 || code >= 500) return c('provider');
  return c('client');
}

export const groq: ProviderAdapter = {
  id: 'groq',
  name: 'Groq',
  isFreeModel: () => true, // a free Groq plan can call every model, within Groq's rate limits
  probeModel: 'llama-3.1-8b-instant',

  chat(secret, body, signal) {
    return fetch(`${BASE}/chat/completions`, { method: 'POST', headers: headers(secret), body: JSON.stringify(body), signal });
  },

  classify: classifyGroq,

  async checkKey(secret) {
    const t = Date.now();
    try {
      const r = await fetch(`${BASE}/models`, { headers: headers(secret), signal: AbortSignal.timeout(10_000) });
      const latencyMs = Date.now() - t;
      if (r.ok) return { ok: true, status: 200, latencyMs };
      return { ok: false, status: r.status, latencyMs, error: classifyGroq(r.status, r.headers, await r.json().catch(() => ({}))) };
    } catch (err: any) {
      return { ok: false, status: 0, latencyMs: Date.now() - t, error: { cls: 'provider', status: 0, message: err.message } };
    }
  },

  async probe(secret, model) {
    const t = Date.now();
    try {
      const r = await fetch(`${BASE}/chat/completions`, {
        method: 'POST', headers: headers(secret), signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      });
      const j: any = await r.json().catch(() => ({}));
      const latencyMs = Date.now() - t;
      if (!r.ok || j.error) return { ok: false, status: r.status, latencyMs, error: classifyGroq(r.status, r.headers, j) };
      return { ok: true, status: 200, latencyMs };
    } catch (err: any) {
      return { ok: false, status: 0, latencyMs: Date.now() - t, error: { cls: 'provider', status: 0, message: err.message } };
    }
  },

  async listModels(secret) {
    if (!secret) return []; // Groq's catalog needs a key; it syncs once one is added
    const r = await fetch(`${BASE}/models`, { headers: headers(secret), signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`Groq models ${r.status}`);
    const { data } = (await r.json()) as any;
    return data
      .filter((m: any) => m.active !== false && !/whisper|tts|orpheus|playai|guard/i.test(m.id)) // chat models only
      .map((m: any) => ({
        model: m.id, name: m.id, contextLength: m.context_window ?? null, isFree: true, refModel: null,
        // shortcut: Groq's API has no prices, so cost shows $0 (true on the free plan); set prices in Model catalog if you use a paid Groq plan
        inputPerM: 0, outputPerM: 0,
      }));
  },
};
