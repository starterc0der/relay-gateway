import type { FastifyInstance } from 'fastify';
import { q, q1, redis, audit, getSettings, setSettings, hashPassword, randomToken } from '../core.ts';
import { bad, notFound, ownerOnly, HttpError } from './util.ts';

const EDITABLE = ['workspace_name', 'require_2fa', 'ip_allowlist', 'store_bodies', 'retention_days', 'default_markup_pct', 'currency', 'public_base_url'];

export function registerSettings(r: FastifyInstance) {
  r.get('/api/admin/settings', async (req) => {
    const [s, users, sessions] = await Promise.all([
      getSettings(),
      q('select id, email, name, role, totp_enabled, last_active, created_at from admin_users order by created_at'),
      q('select id, ip, user_agent, created_at, last_seen from sessions where user_id=$1 order by last_seen desc', [req.admin!.id]),
    ]);
    return { settings: s, users, sessions: sessions.map((x) => ({ ...x, current: x.id === req.admin!.sessionId, id: x.id.slice(0, 16) })), me: req.admin!.id };
  });

  r.patch('/api/admin/settings', async (req) => {
    if (req.admin!.role === 'viewer') throw bad('Viewers cannot change settings');
    const b = req.body as any;
    const patch = Object.fromEntries(Object.entries(b).filter(([k]) => EDITABLE.includes(k)));
    if (('require_2fa' in patch || 'ip_allowlist' in patch) && req.admin!.role !== 'owner') throw new HttpError(403, 'Only an Owner can change 2FA and IP allowlist settings');
    if ('retention_days' in patch && !(Number(patch.retention_days) >= 1 && Number(patch.retention_days) <= 400)) throw bad('Retention must be 1-400 days');
    if ('ip_allowlist' in patch) {
      if (!Array.isArray(patch.ip_allowlist)) throw bad('ip_allowlist must be a list');
      const bad_ = (patch.ip_allowlist as string[]).find((e) => !/^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(e));
      if (bad_) throw bad(`Invalid IP or range: ${bad_}`);
    }
    await setSettings(patch);
    await audit(req.admin!.email, `Changed settings: ${Object.keys(patch).join(', ')}`, 'workspace');
    return { ok: true };
  });

  r.get('/api/admin/audit', async (req) => {
    const { before, limit = 50 } = req.query as any;
    return q(`select * from audit_log where ($1::timestamptz is null or at < $1) order by at desc limit $2`, [before ?? null, Math.min(Number(limit), 500)]);
  });

  // ---------- team ----------
  r.post('/api/admin/users', async (req, reply) => {
    if (!ownerOnly(req, reply)) return;
    const { email, name, role } = req.body as any;
    if (!/^\S+@\S+$/.test(email ?? '') || !name) throw bad('Name and a valid email are required');
    if (!['owner', 'admin', 'viewer'].includes(role)) throw bad('Role must be owner, admin or viewer');
    if (await q1('select 1 from admin_users where email=lower($1)', [email])) throw bad('This email is already a member');
    const password = randomToken(12);
    await q('insert into admin_users(email,name,password_hash,role) values(lower($1),$2,$3,$4)', [email, name, await hashPassword(password), role]);
    await audit(req.admin!.email, `Invited ${role}`, email);
    return { password }; // shown once; the member changes it after signing in
  });

  r.patch('/api/admin/users/:id', async (req, reply) => {
    if (!ownerOnly(req, reply)) return;
    const id = Number((req.params as any).id);
    const { role } = req.body as any;
    if (!['owner', 'admin', 'viewer'].includes(role)) throw bad('Invalid role');
    const owners = await q1<{ n: number }>(`select count(*)::int n from admin_users where role='owner' and id<>$1`, [id]);
    if (role !== 'owner' && owners.n === 0) throw bad('The workspace needs at least one Owner');
    const u = await q1('update admin_users set role=$2 where id=$1 returning email', [id, role]);
    if (!u) throw notFound('Member not found');
    await audit(req.admin!.email, `Changed role to ${role}`, u.email);
    return { ok: true };
  });

  r.delete('/api/admin/users/:id', async (req, reply) => {
    if (!ownerOnly(req, reply)) return;
    const id = Number((req.params as any).id);
    if (id === req.admin!.id) throw bad('You cannot remove yourself');
    const owners = await q1<{ n: number }>(`select count(*)::int n from admin_users where role='owner' and id<>$1`, [id]);
    if (owners.n === 0) throw bad('The workspace needs at least one Owner');
    const u = await q1('delete from admin_users where id=$1 returning email', [id]);
    if (!u) throw notFound('Member not found');
    await audit(req.admin!.email, 'Removed member', u.email);
    return { ok: true };
  });

  r.delete('/api/admin/sessions/:prefix', async (req) => {
    const prefix = String((req.params as any).prefix);
    await q(`delete from sessions where user_id=$1 and id like $2 || '%' and id <> $3`, [req.admin!.id, prefix, req.admin!.sessionId]);
    return { ok: true };
  });

  // ---------- danger zone ----------
  r.post('/api/admin/danger/pause', async (req, reply) => {
    if (!ownerOnly(req, reply)) return;
    const paused = !!(req.body as any)?.paused;
    await setSettings({ traffic_paused: paused });
    await audit(req.admin!.email, paused ? 'Paused all traffic' : 'Resumed traffic', 'workspace');
    return { ok: true };
  });

  r.post('/api/admin/danger/revoke-client-keys', async (req, reply) => {
    if (!ownerOnly(req, reply)) return;
    if ((req.body as any)?.confirm !== 'REVOKE') throw bad('Type REVOKE to confirm');
    const r2 = await q(`update client_keys set status='revoked' where status='active' returning id`);
    await audit(req.admin!.email, `Revoked all ${r2.length} client API keys`, 'workspace');
    return { revoked: r2.length };
  });

  r.post('/api/admin/danger/reset-key-state', async (req, reply) => {
    if (!ownerOnly(req, reply)) return;
    await redis.del('keystate');
    await audit(req.admin!.email, 'Reset live key state (reseeded from database)', 'workspace');
    return { ok: true };
  });
}
