import type { Classified, ProviderAdapter } from './types.ts';

// NVIDIA API Catalog (build.nvidia.com): OpenAI-compatible chat, free tier is rate limited, not request capped
const BASE = 'https://integrate.api.nvidia.com/v1';
// tiny authenticated call: 200 for a good key, 403 for a bad one, no tokens spent
const CHECK = 'https://api.nvcf.nvidia.com/v2/nvcf/functions?visibility=private';
const headers = (secret: string) => ({ Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' });

export function classifyNvidia(status: number, h: Headers | null, body: any): Classified {
  // errors come as problem+json ({ title, detail }) or OpenAI style ({ error: { message } })
  const message = String(body?.detail ?? body?.error?.message ?? (typeof body === 'string' ? body : `HTTP ${status}`)).slice(0, 300);
  const code = Number(status) || 500;
  const c = (cls: Classified['cls'], untilMs?: number): Classified => ({ cls, status: code, message, untilMs });

  if (code === 401 || code === 403) return c('auth');
  if (code === 402) return c('credits');
  if (code === 404 || code === 410) return c('model'); // 410 = model reached end of life
  if (code === 429) return c('rate_limit', Date.now() + ((Number(h?.get('retry-after')) || 60) * 1000));
  if (code === 502 || code === 503 || code === 504) return c('upstream');
  if (code === 408 || code >= 500) return c('provider');
  return c('client');
}

export const nvidia: ProviderAdapter = {
  id: 'nvidia',
  name: 'NVIDIA',
  isFreeModel: () => true, // the free API Catalog key can call every listed model, within its rate limit
  probeModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',

  chat(secret, body, signal) {
    return fetch(`${BASE}/chat/completions`, { method: 'POST', headers: headers(secret), body: JSON.stringify(body), signal });
  },

  classify: classifyNvidia,

  async checkKey(secret) {
    const t = Date.now();
    try {
      const r = await fetch(CHECK, { headers: headers(secret), signal: AbortSignal.timeout(10_000) });
      const latencyMs = Date.now() - t;
      if (r.ok) return { ok: true, status: 200, latencyMs };
      return { ok: false, status: r.status, latencyMs, error: classifyNvidia(r.status, r.headers, await r.json().catch(() => ({}))) };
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
      if (!r.ok || j.error) return { ok: false, status: r.status, latencyMs, error: classifyNvidia(r.status, r.headers, j) };
      return { ok: true, status: 200, latencyMs };
    } catch (err: any) {
      return { ok: false, status: 0, latencyMs: Date.now() - t, error: { cls: 'provider', status: 0, message: err.message } };
    }
  },

  async listModels() {
    const r = await fetch(`${BASE}/models`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`NVIDIA models ${r.status}`);
    const { data } = (await r.json()) as any;
    return data
      // chat models only: drop embedders, guards, detectors, translators, code-completion
      .filter((m: any) => !/embed|guard|safety|clip|detector|retriever|gliner|translate|calibration|starcoder|decider|topic-control|cosmos/i.test(m.id))
      .map((m: any) => ({
        model: m.id, name: m.id, contextLength: null, isFree: true, refModel: null,
        // shortcut: the catalog has no prices or context sizes, so cost shows $0 (true on the free key); set prices in Model catalog for a paid NVIDIA plan
        inputPerM: 0, outputPerM: 0,
      }));
  },
};
