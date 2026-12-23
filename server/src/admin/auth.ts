import type { FastifyInstance } from 'fastify';
import { q, q1, sha256, randomToken, hashPassword, verifyPassword, newTotpSecret, verifyTotp, audit, getSettings, config } from '../core.ts';
import { SESSION_COOKIE, requireAdmin, ipAllowed, bad } from './util.ts';

const cookieOpts = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure: config.cookieSecure, maxAge: 7 * 86400 };

// Simple brute-force brake: 10 failed logins per IP per 15 min.
const fails = new Map<string, { n: number; at: number }>();
const tooMany = (ip: string) => { const f = fails.get(ip); return !!f && Date.now() - f.at < 15 * 60e3 && f.n >= 10; };
const noteFail = (ip: string) => { const f = fails.get(ip); fails.set(ip, f && Date.now() - f.at < 15 * 60e3 ? { n: f.n + 1, at: f.at } : { n: 1, at: Date.now() }); };

export function registerAuth(app: FastifyInstance) {
  // Public: is this a fresh install?
  app.get('/api/admin/auth/state', async () => {
    const r = await q1<{ n: number }>('select count(*)::int n from admin_users');
    return { needsSetup: r.n === 0 };
  });

  app.post('/api/admin/auth/setup', async (req, reply) => {
    const { email, name, password } = req.body as any;
    if (!email || !name || !password || password.length < 10) throw bad('Name, email and a password of at least 10 characters are required');
    const c = await q1<{ n: number }>('select count(*)::int n from admin_users');
    if (c.n > 0) throw bad('Already set up');
    const u = await q1('insert into admin_users(email,name,password_hash,role) values(lower($1),$2,$3,$4) returning id', [email, name, hashPassword(password), 'owner']);
    await audit(email, 'Created workspace owner', email);
    return startSession(u.id, req, reply);
  });

  app.post('/api/admin/auth/login', async (req, reply) => {
    if (tooMany(req.ip)) return reply.code(429).send({ error: 'too_many_attempts', message: 'Too many attempts. Try again in 15 minutes.' });
    const { email, password, code } = req.body as any;
    const u = await q1('select * from admin_users where email = lower($1)', [email ?? '']);
    if (!u || !verifyPassword(password ?? '', u.password_hash)) { noteFail(req.ip); return reply.code(401).send({ error: 'invalid', message: 'Wrong email or password' }); }
    const s = await getSettings();
    if (!ipAllowed(req.ip, s.ip_allowlist)) return reply.code(403).send({ error: 'ip_not_allowed', message: 'Your IP is not on the allowlist' });
    if (u.totp_enabled) {
      if (!code) return reply.code(401).send({ error: 'totp_required', message: 'Enter the 6-digit code from your authenticator app' });
      if (!verifyTotp(u.totp_secret, String(code))) { noteFail(req.ip); return reply.code(401).send({ error: 'totp_invalid', message: 'Wrong code' }); }
    }
    fails.delete(req.ip);
    return startSession(u.id, req, reply);
  });

  async function startSession(userId: number, req: any, reply: any) {
    const token = randomToken();
    await q('insert into sessions(id,user_id,ip,user_agent) values($1,$2,$3,$4)', [sha256(token), userId, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300)]);
    reply.setCookie(SESSION_COOKIE, token, cookieOpts);
    return { ok: true };
  }

  app.register(async (r) => {
    r.addHook('preHandler', requireAdmin);

    r.post('/api/admin/auth/logout', async (req, reply) => {
      await q('delete from sessions where id=$1', [req.admin!.sessionId]);
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return { ok: true };
    });

    r.get('/api/admin/auth/me', async (req) => {
      const s = await getSettings();
      return { ...req.admin, sessionId: undefined, mustEnroll2fa: s.require_2fa && !req.admin!.totp_enabled && req.admin!.role !== 'viewer' };
    });

    r.post('/api/admin/auth/password', async (req) => {
      const { current, next } = req.body as any;
      const u = await q1('select password_hash from admin_users where id=$1', [req.admin!.id]);
      if (!verifyPassword(current ?? '', u.password_hash)) throw bad('Current password is wrong');
      if (!next || next.length < 10) throw bad('New password must be at least 10 characters');
      await q('update admin_users set password_hash=$2 where id=$1', [req.admin!.id, hashPassword(next)]);
      await q('delete from sessions where user_id=$1 and id<>$2', [req.admin!.id, req.admin!.sessionId]);
      return { ok: true };
    });

    r.post('/api/admin/auth/2fa/setup', async (req) => {
      const secret = newTotpSecret();
      await q('update admin_users set totp_secret=$2, totp_enabled=false where id=$1', [req.admin!.id, secret]);
      const s = await getSettings();
      const label = encodeURIComponent(`${s.workspace_name}:${req.admin!.email}`);
      return { secret, otpauth: `otpauth://totp/${label}?secret=${secret}&issuer=Relay` };
    });
    r.post('/api/admin/auth/2fa/enable', async (req) => {
      const u = await q1('select totp_secret from admin_users where id=$1', [req.admin!.id]);
      if (!u.totp_secret || !verifyTotp(u.totp_secret, String((req.body as any).code ?? ''))) throw bad('Wrong code. Check your phone\'s clock and try again.');
      await q('update admin_users set totp_enabled=true where id=$1', [req.admin!.id]);
      await audit(req.admin!.email, 'Enabled two-factor', req.admin!.email);
      return { ok: true };
    });
    r.post('/api/admin/auth/2fa/disable', async (req) => {
      const u = await q1('select totp_secret, totp_enabled from admin_users where id=$1', [req.admin!.id]);
      if (u.totp_enabled && !verifyTotp(u.totp_secret, String((req.body as any).code ?? ''))) throw bad('Wrong code');
      await q('update admin_users set totp_enabled=false, totp_secret=null where id=$1', [req.admin!.id]);
      await audit(req.admin!.email, 'Disabled two-factor', req.admin!.email);
      return { ok: true };
    });
  });
}
