// In-memory snapshot of config the gateway needs, refreshed in the background
// so the request path never waits on Postgres.
import { q, decrypt, redis } from './core.ts';
import { providers } from './providers/index.ts';
import { compileGuard, type Guard } from './guardrails.ts';

export interface KeyRow { id: number; provider: string; label: string; tier: 'free' | 'paid'; priority: number; weight: number; tags: string[]; secret: string; freeLimit: number }
export interface TargetRow { position: number; provider: string; model: string; key_tier: 'free' | 'paid' | 'any'; key_tag: string | null }
export interface RouteRow { id: number; name: string; strategy: string; max_attempts: number; timeout_ms: number; first_token_ms: number | null; enabled: boolean; targets: TargetRow[] }
export interface ClientKeyRow { keyId: number; clientId: number; clientName: string; status: string; allowed: string[]; quota: number | null; rpm: number | null; markup: number | null; guard: Guard | null }
export interface Price { in: number; out: number; isFree: boolean; ref: string | null }

export const cache = {
  keys: [] as KeyRow[],
  routes: new Map<string, RouteRow>(),
  clientKeys: new Map<string, ClientKeyRow>(), // key_hash -> row
  prices: new Map<string, Price>(),            // `${provider}/${model}`
  disabled: new Map<number, Set<string>>(),
  loadedAt: 0,
};

const secrets = new Map<string, string>(); // secret_enc -> plain, avoids re-decrypting every refresh

export async function refresh() {
  const keys = await q('select id, provider, label, tier, priority, weight, tags, secret_enc, meta from provider_keys');
  cache.keys = keys.map((k) => {
    if (!secrets.has(k.secret_enc)) secrets.set(k.secret_enc, decrypt(k.secret_enc));
    return { id: k.id, provider: k.provider, label: k.label, tier: k.tier, priority: k.priority, weight: k.weight, tags: k.tags, secret: secrets.get(k.secret_enc)!, freeLimit: k.meta?.freeDaily?.limit ?? providers[k.provider]?.freeDailyLimit ?? Infinity };
  });

  const routes = await q('select * from routes');
  const targets = await q('select * from route_targets order by route_id, position');
  cache.routes = new Map(routes.map((r) => [r.name, { ...r, targets: targets.filter((t) => t.route_id === r.id) }]));

  const ck = await q(`select ck.id, ck.key_hash, ck.status, c.id cid, c.name, c.status cstatus, c.allowed_routes, c.monthly_token_quota, c.rpm_limit, c.markup_pct, c.guardrails, c.portal_guardrails
    from client_keys ck join clients c on c.id = ck.client_id`);
  const guards = new Map<number, Guard | null>(); // compiled once per client, shared by its keys
  for (const r of ck) if (!guards.has(r.cid)) guards.set(r.cid, compileGuard(r.guardrails, r.portal_guardrails));
  cache.clientKeys = new Map(ck.map((r) => [r.key_hash, {
    keyId: r.id, clientId: r.cid, clientName: r.name,
    status: r.status === 'active' && r.cstatus === 'active' ? 'active' : r.cstatus === 'suspended' ? 'suspended' : 'revoked',
    allowed: r.allowed_routes, quota: r.monthly_token_quota, rpm: r.rpm_limit, markup: r.markup_pct, guard: guards.get(r.cid) ?? null,
  }]));

  const prices = await q('select provider, model, input_per_m, output_per_m, is_free, ref_model from model_prices');
  cache.prices = new Map(prices.map((p) => [`${p.provider}/${p.model}`, { in: p.input_per_m, out: p.output_per_m, isFree: p.is_free, ref: p.ref_model }]));

  const pipe = redis.pipeline();
  cache.keys.forEach((k) => pipe.smembers(`kdm:${k.id}`));
  const res = (await pipe.exec()) ?? [];
  cache.disabled = new Map(cache.keys.map((k, i) => [k.id, new Set((res[i]?.[1] as string[]) ?? [])]));
  cache.loadedAt = Date.now();
}

export function startCacheLoop(ms = 3000) {
  const tick = () => refresh().catch((e) => console.error('cache refresh failed', e.message));
  setInterval(tick, ms).unref();
  return refresh();
}

/** Cost in USD and the "equivalent cost" at paid prices (for :free models). */
export function priceOf(provider: string, model: string, tin: number, tout: number) {
  const p = cache.prices.get(`${provider}/${model}`);
  if (!p) return { cost: 0, listCost: 0 };
  const calc = (x: Price) => (tin * x.in + tout * x.out) / 1e6;
  const cost = calc(p);
  const ref = p.isFree && p.ref ? cache.prices.get(`${provider}/${p.ref}`) : undefined;
  return { cost, listCost: ref ? calc(ref) : cost };
}
