import type { Classified, ProviderAdapter } from './types.ts';
import { nextUtcMidnight } from '../core.ts';

const BASE = process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1'; // override only for local testing
const headers = (secret: string) => ({ Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'X-Title': 'Relay' });

export function classifyOpenRouter(status: number, h: Headers | null, body: any): Classified {
  const e = body?.error ?? {};
  const meta = e.metadata ?? {};
  const message = String(e.message ?? (typeof body === 'string' ? body : `HTTP ${status}`)).slice(0, 300);
  const type = meta.error_type as string | undefined;
  const code = Number(e.code) || status;
  const fromUpstream = !!meta.provider_name || /upstream/i.test(message);
  const c = (cls: Classified['cls'], untilMs?: number): Classified => ({ cls, status: code, message, untilMs });

  if (code === 401) return c('auth');
  if (code === 402) return c('credits');
  if (code === 403) return type === 'permission_denied' || type === 'authentication' ? c('auth') : c('client');
  if (code === 429) {
    if (fromUpstream) return c('upstream');
    const reset = Number(h?.get('x-ratelimit-reset')) || 0; // ms since epoch
    const retryAfter = Number(h?.get('retry-after')) || 0;
    // Free models: per-day cap. Message names it; a reset far away also means daily.
    if (/per-day|per day|daily/i.test(message) || (reset && reset - Date.now() > 120_000))
      return c('daily_exhausted', reset > Date.now() ? reset : nextUtcMidnight());
    const until = reset > Date.now() ? reset : retryAfter ? Date.now() + retryAfter * 1000 : undefined;
    return c('rate_limit', until);
  }
  if (code === 404) return c('model');
  if (code === 502 || code === 503 || (code >= 500 && fromUpstream)) return c('upstream');
  if (code === 408 || code >= 500) return c('provider');
  return c('client');
}

export const openrouter: ProviderAdapter = {
  id: 'openrouter',
  name: 'OpenRouter',
  isFreeModel: (model) => model.endsWith(':free'),
  freeDailyLimit: 50,

  chat(secret, body, signal) {
    return fetch(`${BASE}/chat/completions`, { method: 'POST', headers: headers(secret), body: JSON.stringify(body), signal });
  },

  classify: classifyOpenRouter,

  async checkKey(secret) {
    const t = Date.now();
    try {
      const r = await fetch(`${BASE}/key`, { headers: headers(secret), signal: AbortSignal.timeout(10_000) });
      const latencyMs = Date.now() - t;
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) return { ok: false, status: r.status, latencyMs, error: classifyOpenRouter(r.status, r.headers, j) };
      const d = j.data ?? {};
      return {
        ok: true, status: 200, latencyMs,
        freeDaily: d.free_model_daily_requests,
        creditsRemaining: d.limit_remaining ?? null,
        isFreeTier: d.is_free_tier,
        label: d.label,
      };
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
      // OpenRouter can answer 200 with only an error object when the provider fails after headers.
      if (!r.ok || j.error) return { ok: false, status: r.status, latencyMs, error: classifyOpenRouter(j.error?.code ?? r.status, r.headers, j) };
      return { ok: true, status: 200, latencyMs };
    } catch (err: any) {
      return { ok: false, status: 0, latencyMs: Date.now() - t, error: { cls: 'provider', status: 0, message: err.message } };
    }
  },

  async listModels() {
    const r = await fetch(`${BASE}/models`, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`OpenRouter models ${r.status}`);
    const { data } = (await r.json()) as any;
    const ids = new Set<string>(data.map((m: any) => m.id));
    return data.map((m: any) => {
      const isFree = m.id.endsWith(':free');
      const base = m.id.replace(/:free$/, '');
      return {
        model: m.id,
        name: m.name ?? m.id,
        // shortcut: OpenRouter prices router models (openrouter/auto…) at -1 = "varies"; stored as 0 so costs never go negative, read usage.cost from the response if those models get used
        inputPerM: Math.max(0, Number(m.pricing?.prompt ?? 0)) * 1e6,
        outputPerM: Math.max(0, Number(m.pricing?.completion ?? 0)) * 1e6,
        contextLength: m.context_length ?? null,
        isFree,
        refModel: isFree && ids.has(base) ? base : null,
      };
    });
  },
};
