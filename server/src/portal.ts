// Client portal: a bot owner sees only their own usage, quota, keys and status.
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { q, q1, redis, audit, sha256, randomToken, verifyPassword, utcMonth, config, getSettings, loginAllowed, loginSucceeded } from './core.ts';
import { issueClientKey } from './admin/clients.ts';
import { bad, notFound, fill, BIN, parseRange } from './admin/util.ts';
import { validGuardrails, compileGuard } from './guardrails.ts';

const COOKIE = 'relay_portal';
declare module 'fastify' { interface FastifyRequest { clientId?: number } }

async function requireClient(req: FastifyRequest, reply: FastifyReply) {
  const t = req.cookies[COOKIE];
  const s = t ? await q1(`select ps.client_id from portal_sessions ps join clients c on c.id = ps.client_id
    where ps.id=$1 and ps.created_at > now() - interval '7 days' and c.portal_password_hash is not null`, [sha256(t)]) : null;
  if (!s) return reply.code(401).send({ error: 'unauthenticated' });
  req.clientId = s.client_id;
}

export function registerPortal(app: FastifyInstance) {
  app.post('/api/portal/login', async (req, reply) => {
    const { email, password } = req.body as any;
    if (!(await loginAllowed('portal', req.ip, String(email ?? '')))) return reply.code(429).send({ message: 'Too many attempts. Try again in 15 minutes.' });
    const c = await q1('select id, portal_password_hash from clients where lower(contact_email)=lower($1) and portal_password_hash is not null', [email ?? '']);
    if (!(await verifyPassword(String(password ?? ''), c?.portal_password_hash))) return reply.code(401).send({ message: 'Wrong email or password' });
    await loginSucceeded('portal', req.ip, String(email));
    const token = randomToken();
    await q('insert into portal_sessions(id,client_id) values($1,$2)', [sha256(token), c.id]);
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, maxAge: 7 * 86400 });
    return { ok: true };
  });

  app.register(async (r) => {
    r.addHook('preHandler', requireClient);

    r.post('/api/portal/logout', async (req, reply) => {
      await q('delete from portal_sessions where id=$1', [sha256(req.cookies[COOKIE]!)]);
      reply.clearCookie(COOKIE, { path: '/' });
      return { ok: true };
    });

    r.get('/api/portal/me', async (req) => {
      const id = req.clientId!;
      const rg = parseRange({ range: '24h' });
      const s = await getSettings();
      const c = await q1(`select id, name, contact_email, plan, allowed_routes, monthly_token_quota, rpm_limit, status, portal_guardrails, guardrails from clients where id=$1`, [id]);
      const kpi = `count(*)::int requests, count(*) filter (where status <> 'failed')::int ok, coalesce(sum(tokens_in),0)::bigint tin, coalesce(sum(tokens_out),0)::bigint tout`;
      const [cur, prev, series, keys, routes] = await Promise.all([
        q1(`select ${kpi} from usage_events where client_id=$1 and at >= $2 and at < $3`, [id, rg.from, rg.to]),
        q1(`select ${kpi} from usage_events where client_id=$1 and at >= $2 and at < $3`, [id, rg.prevFrom, rg.from]),
        q(`select ${BIN(rg.bucket)} t, count(*)::int requests from usage_events where client_id=$1 and at >= $2 and at < $3 group by 1 order by 1`, [id, rg.from, rg.to]),
        q('select id, name, prefix, status, created_at, last_used_at from client_keys where client_id=$1 order by created_at desc', [id]),
        q('select name from routes where enabled order by name'),
      ]);
      // the operator's rules apply but stay private: the client only learns that some exist
      const { guardrails: op, portal_guardrails, ...client } = c;
      const guardrails = { ...portal_guardrails, operator: !!compileGuard(op, null) };
      const allowed = routes.map((r) => r.name).filter((n) => !c.allowed_routes.length || c.allowed_routes.includes(n));
      // Status: share of this client's requests that did not end in a 503, per route, over kept history.
      const uptime = await q(`select route, count(*)::int n, count(*) filter (where http_status = 503)::int bad from usage_events where client_id=$1 and route = any($2) group by 1`, [id, allowed]);
      const incidents = await q(`select title, opened_at, resolved_at, subject_id from alerts where type='route_exhausted' and subject_id = any($1) order by opened_at desc limit 5`, [allowed]);
      return {
        client, guardrails, cur, prev, series: fill(series, rg, { requests: 0 }), keys,
        quotaUsed: Number(await redis.get(`quota:${id}:${utcMonth()}`)) || 0,
        routes: allowed.map((name) => { const u = uptime.find((x) => x.route === name); return { name, uptime: u?.n ? 1 - u.bad / u.n : null }; }),
        incidents, baseUrl: s.public_base_url, paused: s.traffic_paused,
      };
    });

    // The client's own guardrails; they add to the operator's and can't remove them.
    r.put('/api/portal/guardrails', async (req) => {
      const guardrails = validGuardrails(req.body);
      const c = await q1('update clients set portal_guardrails=$2 where id=$1 returning name', [req.clientId, JSON.stringify(guardrails)]);
      await audit('client portal', 'Changed own guardrails', c.name);
      return { ok: true, guardrails };
    });

    r.post('/api/portal/keys', async (req) => {
      const n = await q1<{ n: number }>(`select count(*)::int n from client_keys where client_id=$1 and status='active'`, [req.clientId]);
      if (n.n >= 10) throw bad('You can have at most 10 active keys');
      return { key: await issueClientKey(req.clientId!, String((req.body as any)?.name ?? 'portal').slice(0, 40)) };
    });

    r.delete('/api/portal/keys/:id', async (req) => {
      const k = await q1(`update client_keys set status='revoked' where id=$1 and client_id=$2 returning id`, [Number((req.params as any).id), req.clientId]);
      if (!k) throw notFound('Key not found');
      return { ok: true };
    });
  });
}
