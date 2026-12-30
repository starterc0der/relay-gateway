import type { FastifyInstance } from 'fastify';
import { q, q1, redis, audit, utcDay, db } from '../core.ts';
import { cache, refresh } from '../cache.ts';
import { getStates } from '../keystate.ts';
import { plan, isFreeModel } from '../router.ts';
import { providers } from '../providers/index.ts';
import { syncPrices } from '../prices.ts';
import { bad, notFound } from './util.ts';

const STRATEGIES = ['priority', 'round_robin', 'weighted', 'latency', 'cost'];
const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;

function validTargets(targets: any[]) {
  if (!Array.isArray(targets) || !targets.length) throw bad('Add at least one target');
  return targets.map((t, i) => {
    if (!providers[t.provider]) throw bad(`Target ${i + 1}: unknown provider`);
    if (!t.model) throw bad(`Target ${i + 1}: model is required`);
    return { provider: t.provider, model: String(t.model).trim(), key_tier: ['free', 'paid', 'any'].includes(t.key_tier) ? t.key_tier : 'any', key_tag: t.key_tag || null };
  });
}

async function saveTargets(routeId: number, targets: ReturnType<typeof validTargets>) {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query('delete from route_targets where route_id=$1', [routeId]);
    for (const [i, t] of targets.entries())
      await c.query('insert into route_targets(route_id,position,provider,model,key_tier,key_tag) values($1,$2,$3,$4,$5,$6)', [routeId, i, t.provider, t.model, t.key_tier, t.key_tag]);
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}

async function planFor(routeName: string) {
  await refresh(); // admin path: fresh config is worth one round trip
  const route = cache.routes.get(routeName);
  if (!route) throw notFound('Route not found');
  const day = utcDay();
  const [states, fd, lat] = await Promise.all([
    getStates(),
    cache.keys.length ? redis.mget(cache.keys.map((k) => `fd:${k.id}:${day}`)) : Promise.resolve([]),
    redis.hgetall('lat'),
  ]);
  const freeUsed = new Map(cache.keys.map((k, i) => [k.id, Number(fd[i]) || 0]));
  const latency = new Map(Object.entries(lat).map(([k, v]) => [Number(k), Number(v)]));
  const rr = Number(await redis.get(`rr:${route.name}`)) + 1 || 1;
  return { route, states, steps: plan({ route, keys: cache.keys, states, disabled: cache.disabled, freeUsed, latency, prices: cache.prices, rr }) };
}

export function registerRoutes(r: FastifyInstance) {
  r.get('/api/admin/routes', async () => {
    const routes = await q('select * from routes order by name');
    const targets = await q('select * from route_targets order by route_id, position');
    const stats = await q(`select route, model, count(*)::int n, count(*) filter (where status <> 'failed')::int ok,
        percentile_cont(0.5) within group (order by latency_ms) p50
      from usage_events where at > now() - interval '24 hours' group by 1, 2`);
    const out = [];
    for (const rt of routes) {
      const { steps } = await planFor(rt.name).catch(() => ({ steps: [] as any[] }));
      out.push({
        ...rt,
        targets: targets.filter((t) => t.route_id === rt.id).map((t) => {
          const step = steps.find((s: any) => s.target.position === t.position);
          const eligible = cache.keys.filter((k) => k.provider === t.provider && (t.key_tier === 'any' || k.tier === t.key_tier) && (!t.key_tag || k.tags.includes(t.key_tag)) && (k.tier !== 'free' || isFreeModel(t.provider, t.model))); // same rule as the router
          const st = stats.find((s) => s.route === rt.name && s.model === t.model);
          return { ...t, free: isFreeModel(t.provider, t.model), keys: eligible.map((k) => ({ id: k.id, label: k.label, ready: !!step?.keys.find((x: any) => x.id === k.id) })), healthy: step?.keys.length ?? 0, total: eligible.length, success: st?.n ? st.ok / st.n : null, p50: st?.p50 ?? null };
        }),
      });
    }
    return out;
  });

  r.post('/api/admin/routes', async (req) => {
    const b = req.body as any;
    if (!NAME.test(b.name ?? '')) throw bad('Name: lowercase letters, digits, dot, dash, underscore');
    if (await q1('select 1 from routes where name=$1', [b.name])) throw bad('A virtual model with this name exists');
    const targets = validTargets(b.targets);
    const rt = await q1('insert into routes(name,description,strategy,max_attempts,timeout_ms) values($1,$2,$3,$4,$5) returning *',
      [b.name, b.description ?? '', STRATEGIES.includes(b.strategy) ? b.strategy : 'priority', Number(b.max_attempts) || 3, Number(b.timeout_ms) || 30000]);
    await saveTargets(rt.id, targets);
    await audit(req.admin!.email, 'Created virtual model', b.name);
    return rt;
  });

  r.patch('/api/admin/routes/:id', async (req) => {
    const id = Number((req.params as any).id);
    const b = req.body as any;
    const rt = await q1('select * from routes where id=$1', [id]);
    if (!rt) throw notFound('Route not found');
    if (b.strategy && !STRATEGIES.includes(b.strategy)) throw bad('Unknown strategy');
    const ma = b.max_attempts ?? rt.max_attempts, to = b.timeout_ms ?? rt.timeout_ms;
    if (ma < 1 || ma > 10) throw bad('Max attempts must be 1-10');
    if (to < 1000 || to > 300000) throw bad('Timeout must be 1-300 s');
    const ft = b.first_token_ms !== undefined ? b.first_token_ms : rt.first_token_ms;
    if (ft != null && !(Number.isInteger(ft) && ft >= 1000 && ft <= 120000)) throw bad('First token limit must be 1-120 s, or empty for none');
    await q('update routes set description=$2, strategy=$3, max_attempts=$4, timeout_ms=$5, enabled=$6, first_token_ms=$7 where id=$1',
      [id, b.description ?? rt.description, b.strategy ?? rt.strategy, ma, to, b.enabled ?? rt.enabled, ft]);
    if (b.targets) await saveTargets(id, validTargets(b.targets));
    await audit(req.admin!.email, b.targets ? 'Changed fallback chain' : 'Edited route settings', rt.name);
    return { ok: true };
  });

  r.delete('/api/admin/routes/:id', async (req) => {
    const rt = await q1('delete from routes where id=$1 returning name', [Number((req.params as any).id)]);
    if (!rt) throw notFound('Route not found');
    await audit(req.admin!.email, 'Deleted virtual model', rt.name);
    return { ok: true };
  });

  // Which key would serve a request right now, and why.
  r.post('/api/admin/routes/simulate', async (req) => {
    const { route: name, clientId } = req.body as any;
    const { route, states, steps } = await planFor(name);
    const lines: { text: string; kind: 'ok' | 'skip' | 'info' }[] = [];
    if (clientId) {
      const c = await q1('select name, allowed_routes, status from clients where id=$1', [clientId]);
      if (!c) throw notFound('Client not found');
      const allowed = !c.allowed_routes.length || c.allowed_routes.includes(name);
      lines.push({ kind: allowed && c.status === 'active' ? 'ok' : 'skip', text: c.status !== 'active' ? `Client ${c.name} is suspended: the request is rejected (403).` : allowed ? `Client ${c.name} may use '${name}'.` : `Client ${c.name} may not use '${name}': the request is rejected (404).` });
    }
    lines.push({ kind: 'info', text: `Route '${name}', strategy ${route.strategy}, up to ${route.max_attempts} attempts within ${route.timeout_ms / 1000}s.` });
    const order: { label: string; model: string; target: number }[] = [];
    for (const [i, s] of steps.entries()) {
      const name = i === 0 ? 'Primary' : `Fallback ${i}`;
      lines.push({ kind: s.keys.length ? 'ok' : 'skip', text: `${name}: ${s.target.model} (${s.target.key_tier} keys${s.target.key_tag ? `, tag ${s.target.key_tag}` : ''}). ${s.keys.length} ready: ${s.keys.map((k) => k.label).join(', ') || 'none'}.` });
      for (const sk of s.skipped) {
        const st = states.get(sk.keyId);
        const extra = st?.until ? `, back ${new Date(st.until).toISOString().slice(11, 19)} UTC` : '';
        lines.push({ kind: 'skip', text: `${sk.label} skipped: ${sk.reason}${extra}.` });
      }
      s.keys.forEach((k) => order.push({ label: k.label, model: s.target.model, target: i }));
    }
    const pick = order[0] ?? null;
    if (order.length > 1) lines.push({ kind: 'info', text: `If ${order[0].label} fails: ${order.slice(1, route.max_attempts).map((o) => `${o.label} (${o.model})`).join(', then ')}.` });
    return { pick, order: order.slice(0, route.max_attempts), lines };
  });

  // ---------- model catalog ----------
  r.get('/api/admin/models', async (req) => {
    const { q: search = '', free, used, page } = req.query as any;
    const size = page === undefined ? 500 : 50, p = Math.max(1, Math.floor(Number(page)) || 1); // the chain picker asks without a page and gets the first 500
    const where = `($1 = '' or model ilike '%' || $1 || '%' or name ilike '%' || $1 || '%') and ($2::boolean is null or is_free = $2)
      and (not $3 or exists(select 1 from route_targets t where t.provider=m.provider and t.model=m.model))`;
    const args = [String(search), free === undefined || free === '' ? null : free === 'true', used === 'true'];
    const rows = await q(`select m.*, exists(select 1 from route_targets t where t.provider=m.provider and t.model=m.model) used
      from model_prices m where ${where} order by is_free desc, model limit ${size} offset ${(p - 1) * size}`, args);
    const count = (await q1(`select count(*)::int n from model_prices m where ${where}`, args)).n;
    return { models: rows, count, page: p, size, total: (await q1('select count(*)::int n from model_prices')).n };
  });
  r.patch('/api/admin/models', async (req) => {
    const { provider, model, input_per_m, output_per_m } = req.body as any;
    if (!(input_per_m >= 0) || !(output_per_m >= 0)) throw bad('Prices must be 0 or more');
    const m = await q1('update model_prices set input_per_m=$3, output_per_m=$4, override=true where provider=$1 and model=$2 returning model', [provider, model, input_per_m, output_per_m]);
    if (!m) throw notFound('Model not found');
    await audit(req.admin!.email, 'Overrode model price', model);
    return { ok: true };
  });
  r.post('/api/admin/models/sync', async (req) => {
    if ((req.body as any)?.reset) await q('update model_prices set override=false');
    return { synced: await syncPrices() };
  });
}
