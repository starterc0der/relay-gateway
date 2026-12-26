import type { FastifyInstance } from 'fastify';
import { EventEmitter } from 'node:events';
import { q, q1, redis, newRedis, encrypt, secretHash, audit, utcDay, getSettings } from '../core.ts';
import { getStates, setState, type KeyState } from '../keystate.ts';
import { providers, adapter } from '../providers/index.ts';
import { checkKey, deleteKeyState } from '../worker/health.ts';
import { bad, notFound } from './util.ts';
import { syncPrices } from '../prices.ts';

const pub = (k: any) => { const { secret_enc, ...rest } = k; return rest; };

/** Live status of every key: Redis state + today's free usage + last-hour stats. */
export async function keySnapshot() {
  const keys = await q('select id, label, provider, tier, priority, meta, status_changed_at from provider_keys order by provider, label');
  if (!keys.length) return [];
  const [states, fd, kf, stats] = await Promise.all([
    getStates(),
    redis.mget(keys.map((k) => `fd:${k.id}:${utcDay()}`)),
    redis.mget(keys.map((k) => `kf:${k.id}`)),
    q(`select (a->>'keyId')::int id, count(*)::int n, count(*) filter (where (a->>'status')::int = 200)::int ok,
         percentile_cont(0.5) within group (order by (a->>'ms')::int) p50
       from usage_events u, jsonb_array_elements(u.attempt_log) a where u.at > now() - interval '1 hour' group by 1`),
  ]);
  const by = new Map(stats.map((s) => [s.id, s]));
  return keys.map((k, i) => {
    const st: KeyState = states.get(k.id) ?? { s: 'healthy', at: Date.now() };
    const s = by.get(k.id);
    return {
      id: k.id, label: k.label, provider: k.provider, tier: k.tier, priority: k.priority,
      state: st.s, reason: st.reason ?? null, until: st.until ?? null, step: st.step ?? 0, since: st.at,
      failures: Number(kf[i]) || 0,
      freeUsed: Math.max(Number(fd[i]) || 0, k.meta?.freeDaily?.used ?? 0), freeLimit: k.meta?.freeDaily?.limit ?? providers[k.provider]?.freeDailyLimit ?? null, // null: provider has no daily cap
      lastCheckAt: k.meta?.lastCheckAt ?? null, lastCheckMs: k.meta?.lastCheckMs ?? null,
      requests1h: s?.n ?? 0, success1h: s?.n ? s.ok / s.n : null, p50: s?.p50 ?? null,
    };
  });
}

// One Redis subscriber per process, fanned out to every open SSE connection.
const bus = new EventEmitter(); bus.setMaxListeners(0);
let subscribed = false;
function ensureSub() {
  if (subscribed) return; subscribed = true;
  const sub = newRedis();
  void sub.subscribe('keystate');
  sub.on('message', (_c, msg) => bus.emit('change', JSON.parse(msg)));
}

export function registerKeys(r: FastifyInstance) {
  r.get('/api/admin/providers', async () => Object.values(providers).map((p) => ({ id: p.id, name: p.name })));

  r.get('/api/admin/keys/live', async () => keySnapshot());

  // SSE: full snapshot every 60 s, plus each state change the moment it happens.
  r.get('/api/admin/keys/stream', async (req, reply) => {
    ensureSub();
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const snapshot = async () => { try { send('snapshot', { at: Date.now(), keys: await keySnapshot() }); } catch {} };
    const onChange = async (ev: any) => {
      try {
        const keys = await keySnapshot();
        send('change', { event: ev, key: keys.find((k) => k.id === ev.keyId) ?? null });
      } catch {}
    };
    await snapshot();
    const t1 = setInterval(snapshot, 60_000);
    const t2 = setInterval(() => res.write(': ping\n\n'), 20_000); // keep proxies from closing an idle stream
    bus.on('change', onChange);
    req.raw.on('close', () => { clearInterval(t1); clearInterval(t2); bus.off('change', onChange); });
  });

  r.get('/api/admin/keys', async () => {
    const keys = await q('select * from provider_keys order by provider, priority, label');
    const live = new Map((await keySnapshot()).map((k) => [k.id, k]));
    const stats = await q(`select (a->>'keyId')::int id, count(*)::int attempts, count(*) filter (where (a->>'status')::int = 200)::int ok,
        percentile_cont(0.5) within group (order by (a->>'ms')::int) p50
      from usage_events u, jsonb_array_elements(u.attempt_log) a where u.at > now() - interval '24 hours' group by 1`);
    const tokens = await q(`select key_id id, sum(tokens_in + tokens_out)::bigint tokens, sum(cost) cost, sum(list_cost) list_cost
      from usage_events where at > now() - interval '24 hours' and key_id is not null group by 1`);
    const month = await q(`select key_id id, sum(cost) cost, sum(list_cost) list_cost from usage_events where at >= date_trunc('month', now()) and key_id is not null group by 1`);
    const s = new Map(stats.map((x) => [x.id, x])), t = new Map(tokens.map((x) => [x.id, x])), m = new Map(month.map((x) => [x.id, x]));
    return keys.map((k) => ({
      ...pub(k), live: live.get(k.id),
      attempts24h: s.get(k.id)?.attempts ?? 0, success24h: s.get(k.id)?.attempts ? s.get(k.id).ok / s.get(k.id).attempts : null, p50: s.get(k.id)?.p50 ?? null,
      tokens24h: t.get(k.id)?.tokens ?? 0, cost24h: t.get(k.id)?.cost ?? 0, listCost24h: t.get(k.id)?.list_cost ?? 0,
      monthCost: m.get(k.id)?.cost ?? 0, monthListCost: m.get(k.id)?.list_cost ?? 0,
    }));
  });

  // Validate a secret before saving it (no tokens spent).
  r.post('/api/admin/keys/test', async (req) => {
    const { provider, secret } = req.body as any;
    if (!providers[provider]) throw bad('Unknown provider');
    if (!secret) throw bad('Paste the API key');
    return adapter(provider).checkKey(String(secret).trim());
  });

  r.post('/api/admin/keys', async (req) => {
    const b = req.body as any;
    if (!providers[b.provider]) throw bad('Unknown provider');
    const secret = String(b.secret ?? '').trim();
    if (secret.length < 8) throw bad('Paste the full API key');
    if (!b.label || !/^[\w.-]{1,40}$/.test(b.label)) throw bad('Label: letters, digits, dot, dash or underscore (max 40)');
    if (await q1('select 1 from provider_keys where label=$1', [b.label])) throw bad('A key with this label already exists');
    const hash = secretHash(secret);
    const dup = await q1('select label from provider_keys where provider=$1 and secret_hash=$2', [b.provider, hash]);
    if (dup) throw bad(`This API key is already added as "${dup.label}"`);
    const k = await q1(
      `insert into provider_keys(provider,label,secret_enc,last4,tier,priority,weight,monthly_budget,tags,status,secret_hash)
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
      [b.provider, b.label, encrypt(secret), secret.slice(-4), b.tier === 'paid' ? 'paid' : 'free', Number(b.priority) || 1, Number(b.weight) || 1,
        b.monthly_budget ? Number(b.monthly_budget) : null, (b.tags ?? []).filter(Boolean), b.addToPool === false ? 'paused' : 'healthy', hash],
    );
    await setState(k.id, { s: b.addToPool === false ? 'paused' : 'healthy', reason: 'added' });
    await audit(req.admin!.email, 'Added key', k.label);
    void checkKey(k, undefined, await getSettings()).catch(() => {});
    if (!(await q1('select 1 from model_prices where provider=$1 limit 1', [k.provider]))) void syncPrices().catch(() => {}); // first key of a provider: load its catalog
    return pub(k);
  });

  r.get('/api/admin/keys/:id', async (req) => {
    const id = Number((req.params as any).id);
    const k = await q1('select * from provider_keys where id=$1', [id]);
    if (!k) throw notFound('Key not found');
    const live = (await keySnapshot()).find((x) => x.id === id);
    const containsKey = JSON.stringify([{ keyId: id }]);
    const [events, probes, errors, series, recent, routes, month] = await Promise.all([
      q('select from_state, to_state, reason, at from key_state_events where key_id=$1 order by at desc limit 50', [id]),
      q1(`select count(*)::int n, count(*) filter (where ok)::int ok from probe_results where key_id=$1 and at > now() - interval '24 hours'`, [id]),
      q(`select a->>'cls' cls, count(*)::int n from usage_events u, jsonb_array_elements(u.attempt_log) a
         where u.at > now() - interval '24 hours' and (a->>'keyId')::int = $1 and a->>'cls' is not null group by 1 order by 2 desc`, [id]),
      q(`select date_bin('1 hour', at, timestamptz '1970-01-01') t,
           count(*) filter (where key_id = $1)::int requests,
           coalesce(sum(tokens_in + tokens_out) filter (where key_id = $1), 0)::bigint tokens,
           count(*) filter (where key_id is distinct from $1)::int errors
         from usage_events where at > now() - interval '24 hours' and attempt_log @> $2::jsonb group by 1 order by 1`, [id, containsKey]),
      q(`select u.request_id, u.at, c.name client, u.model, u.attempts, u.status, u.http_status, u.latency_ms, u.tokens_in, u.tokens_out, u.key_id
         from usage_events u left join clients c on c.id = u.client_id where u.attempt_log @> $1::jsonb order by u.at desc limit 20`, [containsKey]),
      q(`select r.name, t.position, t.model from route_targets t join routes r on r.id = t.route_id
         where t.provider = $1 and (t.key_tier = 'any' or t.key_tier = $2) and (t.key_tag is null or t.key_tag = any($3)) order by r.name, t.position`, [k.provider, k.tier, k.tags]),
      q1(`select coalesce(sum(cost),0) cost, coalesce(sum(list_cost),0) list_cost from usage_events where key_id=$1 and at >= date_trunc('month', now())`, [id]),
    ]);
    const incidents = events.filter((e) => e.to_state === 'cooling' && +new Date(e.at) > Date.now() - 86400e3).length;
    const removals = events.filter((e) => e.to_state === 'removed' && +new Date(e.at) > Date.now() - 86400e3).length;
    return { key: pub(k), live, events, probes, errors, series, recent, routes, month, incidents, removals };
  });

  r.patch('/api/admin/keys/:id', async (req) => {
    const id = Number((req.params as any).id);
    const b = req.body as any;
    const k = await q1('select * from provider_keys where id=$1', [id]);
    if (!k) throw notFound('Key not found');
    if (b.label !== undefined && !/^[\w.-]{1,40}$/.test(b.label)) throw bad('Invalid label');
    const next = {
      label: b.label ?? k.label, tier: b.tier ?? k.tier, priority: b.priority ?? k.priority, weight: b.weight ?? k.weight,
      monthly_budget: b.monthly_budget === undefined ? k.monthly_budget : b.monthly_budget || null, tags: b.tags ?? k.tags,
    };
    await q('update provider_keys set label=$2, tier=$3, priority=$4, weight=$5, monthly_budget=$6, tags=$7 where id=$1',
      [id, next.label, next.tier === 'paid' ? 'paid' : 'free', Number(next.priority), Number(next.weight), next.monthly_budget, next.tags]);
    if (b.enableModel) {
      await q('update provider_keys set disabled_models = array_remove(disabled_models, $2) where id=$1', [id, b.enableModel]);
      await redis.srem(`kdm:${id}`, b.enableModel);
    }
    await audit(req.admin!.email, 'Edited key settings', next.label);
    return { ok: true };
  });

  r.delete('/api/admin/keys/:id', async (req) => {
    const id = Number((req.params as any).id);
    const k = await q1('select label from provider_keys where id=$1', [id]);
    if (!k) throw notFound('Key not found');
    if ((req.body as any)?.confirm !== k.label) throw bad(`Type ${k.label} to confirm`);
    await q('delete from provider_keys where id=$1', [id]);
    await deleteKeyState(id);
    await audit(req.admin!.email, 'Deleted key', k.label);
    return { ok: true };
  });

  const action = (name: string, fn: (k: any, body: any, who: string) => Promise<unknown>) =>
    r.post(`/api/admin/keys/:id/${name}`, async (req) => {
      const k = await q1('select * from provider_keys where id=$1', [Number((req.params as any).id)]);
      if (!k) throw notFound('Key not found');
      return (await fn(k, req.body ?? {}, req.admin!.email)) ?? { ok: true };
    });

  action('test', async (k) => checkKey(k, (await getStates()).get(k.id), await getSettings()));
  action('pause', async (k, _b, who) => { await setState(k.id, { s: 'paused', reason: `paused by ${who}` }); await audit(who, 'Paused key', k.label); });
  action('resume', async (k, _b, who) => { await setState(k.id, { s: 'healthy', reason: `resumed by ${who}` }); await audit(who, 'Resumed key', k.label); });
  // Restore = probe first: cooling with an expired timer makes the health worker test it on its next tick.
  action('restore', async (k, _b, who) => { await setState(k.id, { s: 'cooling', reason: `restore requested by ${who}`, until: Date.now(), step: 0 }); await audit(who, 'Restored key to pool', k.label); });
  action('rotate', async (k, b, who) => {
    const secret = String(b.secret ?? '').trim();
    if (secret.length < 8) throw bad('Paste the new API key');
    const hash = secretHash(secret);
    const dup = await q1('select label from provider_keys where provider=$1 and secret_hash=$2 and id<>$3', [k.provider, hash, k.id]);
    if (dup) throw bad(`This API key is already added as "${dup.label}"`);
    await q('update provider_keys set secret_enc=$2, last4=$3, secret_hash=$4, meta = meta || jsonb_build_object(\'rotatedAt\', now()) where id=$1', [k.id, encrypt(secret), secret.slice(-4), hash]);
    await setState(k.id, { s: 'cooling', reason: `rotated by ${who}`, until: Date.now(), step: 0 });
    await audit(who, 'Rotated key', k.label);
  });
}
