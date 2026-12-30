import type { FastifyInstance } from 'fastify';
import { q, q1, redis, audit, sha256, randomToken, hashPassword, utcMonth, getSettings } from '../core.ts';
import { bad, notFound, parseRange, fill, BIN } from './util.ts';
import { validGuardrails } from '../guardrails.ts';

/** New Relay client key. Only its hash and a short prefix are stored. */
export async function issueClientKey(clientId: number, name: string) {
  const key = `rl_live_${randomToken(32)}`;
  await q('insert into client_keys(client_id,name,key_hash,prefix) values($1,$2,$3,$4)', [clientId, name || 'default', sha256(key), `rl_live_…${key.slice(-4)}`]);
  return key;
}

function validLimits(b: any) {
  const num = (v: any) => (v === '' || v == null ? null : Number(v));
  const out = { monthly_token_quota: num(b.monthly_token_quota), rpm_limit: num(b.rpm_limit), markup_pct: num(b.markup_pct) };
  for (const [k, v] of Object.entries(out)) if (v != null && (!Number.isFinite(v) || v < 0)) throw bad(`${k} must be a positive number`);
  return out;
}

export function registerClients(r: FastifyInstance) {
  r.get('/api/admin/clients', async (req) => {
    const rg = parseRange(req.query);
    const s = await getSettings();
    const clients = await q(`select c.*, (select count(*)::int from client_keys k where k.client_id=c.id and k.status='active') keys,
      (select max(last_used_at) from client_keys k where k.client_id=c.id) last_active from clients c order by c.name`);
    const stats = await q(`select client_id id, count(*)::int requests, sum(tokens_in)::bigint tin, sum(tokens_out)::bigint tout,
        count(*) filter (where status='failed')::int failed, sum(cost) cost, sum(list_cost) list_cost
      from usage_events where at >= $1 and at < $2 group by 1`, [rg.from, rg.to]);
    const by = new Map(stats.map((x) => [x.id, x]));
    const month = utcMonth();
    const used = clients.length ? await redis.mget(clients.map((c) => `quota:${c.id}:${month}`)) : [];
    const rows = clients.map((c, i) => {
      const st = by.get(c.id) ?? { requests: 0, tin: 0, tout: 0, failed: 0, cost: 0, list_cost: 0 };
      const markup = c.markup_pct ?? s.default_markup_pct;
      const { portal_password_hash, ...rest } = c;
      return { ...rest, portal: !!portal_password_hash, ...st, billed: st.cost * (1 + markup / 100), markup, quotaUsed: Number(used[i]) || 0 };
    });
    const series = await q(`select ${BIN(rg.bucket)} t, count(*)::int requests, coalesce(sum(tokens_in + tokens_out),0)::bigint tokens, coalesce(sum(cost),0) cost
      from usage_events where at >= $1 and at < $2 group by 1 order by 1`, [rg.from, rg.to]);
    return { clients: rows, series: fill(series, rg, { requests: 0, tokens: 0, cost: 0 }) };
  });

  r.post('/api/admin/clients', async (req) => {
    const b = req.body as any;
    if (!b.name?.trim()) throw bad('Client name is required');
    const lim = validLimits(b);
    const c = await q1(`insert into clients(name,contact_email,plan,allowed_routes,monthly_token_quota,rpm_limit,markup_pct,portal_password_hash)
      values($1,$2,$3,$4,$5,$6,$7,$8) returning id, name`,
      [b.name.trim(), b.contact_email || null, b.plan || 'standard', b.allowed_routes ?? [], lim.monthly_token_quota, lim.rpm_limit, lim.markup_pct, b.portal_password ? await hashPassword(b.portal_password) : null]);
    const key = await issueClientKey(c.id, b.keyName || 'default');
    await audit(req.admin!.email, 'Created client', c.name);
    return { id: c.id, key };
  });

  r.get('/api/admin/clients/:id', async (req) => {
    const id = Number((req.params as any).id);
    const rg = parseRange(req.query);
    const s = await getSettings();
    const c = await q1('select * from clients where id=$1', [id]);
    if (!c) throw notFound('Client not found');
    const where = 'client_id = $1 and at >= $2 and at < $3';
    const p = [id, rg.from, rg.to];
    const [cur, prev, series, models, keysServed, errors, keys, activity] = await Promise.all([
      q1(`select count(*)::int requests, coalesce(sum(tokens_in),0)::bigint tin, coalesce(sum(tokens_out),0)::bigint tout,
           count(*) filter (where status='failed')::int failed, coalesce(sum(cost),0) cost, coalesce(sum(list_cost),0) list_cost from usage_events where ${where}`, p),
      q1(`select count(*)::int requests, coalesce(sum(tokens_in + tokens_out),0)::bigint tokens, count(*) filter (where status='failed')::int failed, coalesce(sum(cost),0) cost
           from usage_events where client_id=$1 and at >= $2 and at < $3`, [id, rg.prevFrom, rg.from]),
      q(`select ${BIN(rg.bucket)} t, count(*)::int requests, coalesce(sum(tokens_in),0)::bigint tin, coalesce(sum(tokens_out),0)::bigint tout,
           count(*) filter (where status='failed')::int failed, coalesce(sum(cost),0) cost from usage_events where ${where} group by 1 order by 1`, p),
      q(`select model, count(*)::int n from usage_events where ${where} and model is not null group by 1 order by 2 desc limit 8`, p),
      q(`select u.key_id, k.label, k.provider, count(*)::int n from usage_events u join provider_keys k on k.id=u.key_id where u.client_id=$1 and u.at >= $2 and u.at < $3 group by 1,2,3 order by 4 desc limit 10`, p),
      q(`select coalesce(error_class, 'unknown') cls, count(*)::int n from usage_events where ${where} and status='failed' group by 1 order by 2 desc`, p),
      q('select id, name, prefix, status, created_at, last_used_at from client_keys where client_id=$1 order by created_at desc', [id]),
      q(`select at, actor, action from audit_log where target=$1 order by at desc limit 20`, [c.name]),
    ]);
    const used = Number(await redis.get(`quota:${id}:${utcMonth()}`)) || 0;
    const markup = c.markup_pct ?? s.default_markup_pct;
    const { portal_password_hash, ...client } = c;
    return { client: { ...client, portal: !!portal_password_hash }, markup, cur, prev, series: fill(series, rg, { requests: 0, tin: 0, tout: 0, failed: 0, cost: 0 }), models, keysServed, errors, keys, activity, quotaUsed: used };
  });

  r.patch('/api/admin/clients/:id', async (req) => {
    const id = Number((req.params as any).id);
    const b = req.body as any;
    const c = await q1('select * from clients where id=$1', [id]);
    if (!c) throw notFound('Client not found');
    const lim = { ...validLimits({ monthly_token_quota: c.monthly_token_quota, rpm_limit: c.rpm_limit, markup_pct: c.markup_pct, ...b }) };
    await q(`update clients set name=$2, contact_email=$3, plan=$4, allowed_routes=$5, monthly_token_quota=$6, rpm_limit=$7, markup_pct=$8, notes=$9 where id=$1`,
      [id, b.name ?? c.name, b.contact_email ?? c.contact_email, b.plan ?? c.plan, b.allowed_routes ?? c.allowed_routes, lim.monthly_token_quota, lim.rpm_limit, lim.markup_pct, b.notes ?? c.notes]);
    // a new portal password also logs out every existing portal session of this client
    if (b.portal_password) { await q('update clients set portal_password_hash=$2 where id=$1', [id, await hashPassword(b.portal_password)]); await q('delete from portal_sessions where client_id=$1', [id]); }
    const guardrails = b.guardrails === undefined ? undefined : validGuardrails(b.guardrails);
    if (guardrails) { await q('update clients set guardrails=$2 where id=$1', [id, JSON.stringify(guardrails)]); await audit(req.admin!.email, 'Changed guardrails', b.name ?? c.name); }
    if (b.portal_password === null) { await q('update clients set portal_password_hash=null where id=$1', [id]); await q('delete from portal_sessions where client_id=$1', [id]); }
    await audit(req.admin!.email, 'Edited client limits', b.name ?? c.name);
    return { ok: true, guardrails };
  });

  r.post('/api/admin/clients/:id/status', async (req) => {
    const id = Number((req.params as any).id);
    const status = (req.body as any).status === 'suspended' ? 'suspended' : 'active';
    const c = await q1('update clients set status=$2 where id=$1 returning name', [id, status]);
    if (!c) throw notFound('Client not found');
    await audit(req.admin!.email, status === 'suspended' ? 'Suspended client' : 'Reactivated client', c.name);
    return { ok: true };
  });

  r.delete('/api/admin/clients/:id', async (req) => {
    const c = await q1('delete from clients where id=$1 returning name', [Number((req.params as any).id)]);
    if (!c) throw notFound('Client not found');
    await audit(req.admin!.email, 'Deleted client', c.name);
    return { ok: true };
  });

  r.post('/api/admin/clients/:id/keys', async (req) => {
    const id = Number((req.params as any).id);
    const c = await q1('select name from clients where id=$1', [id]);
    if (!c) throw notFound('Client not found');
    const name = String((req.body as any)?.name ?? 'default').slice(0, 40);
    const key = await issueClientKey(id, name);
    await audit(req.admin!.email, `Issued API key ${name}`, c.name);
    return { key };
  });

  r.delete('/api/admin/clients/:id/keys/:kid', async (req) => {
    const { id, kid } = req.params as any;
    const k = await q1(`update client_keys set status='revoked' where id=$2 and client_id=$1 returning name`, [Number(id), Number(kid)]);
    if (!k) throw notFound('Key not found');
    const c = await q1('select name from clients where id=$1', [Number(id)]);
    await audit(req.admin!.email, `Revoked API key ${k.name}`, c.name);
    return { ok: true };
  });
}
