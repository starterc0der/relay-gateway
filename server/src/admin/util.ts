import type { FastifyReply, FastifyRequest } from 'fastify';
import net from 'node:net';
import { q1, sha256, getSettings } from '../core.ts';

export interface Admin { id: number; email: string; name: string; role: 'owner' | 'admin' | 'viewer'; totp_enabled: boolean; sessionId: string }
declare module 'fastify' { interface FastifyRequest { admin?: Admin } }

export const SESSION_COOKIE = 'relay_session';

export function ipAllowed(ip: string, list: string[]) {
  if (!list?.length) return true;
  const bl = new net.BlockList();
  for (const e of list) {
    const [addr, bits] = e.split('/');
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    try { bits ? bl.addSubnet(addr, Number(bits), type) : bl.addAddress(addr, type); } catch {}
  }
  const clean = ip.replace(/^::ffff:/, '');
  return bl.check(clean, net.isIPv6(clean) ? 'ipv6' : 'ipv4');
}

/** preHandler for /api/admin/*: session, IP allowlist, read-only for viewers. */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return reply.code(401).send({ error: 'unauthenticated' });
  const row = await q1(`select u.id, u.email, u.name, u.role, u.totp_enabled, s.id sid from sessions s join admin_users u on u.id = s.user_id
    where s.id = $1 and s.last_seen > now() - interval '7 days'`, [sha256(token)]);
  if (!row) return reply.code(401).send({ error: 'unauthenticated' });
  const settings = await getSettings();
  if (!ipAllowed(req.ip, settings.ip_allowlist)) return reply.code(403).send({ error: 'ip_not_allowed' });
  req.admin = { id: row.id, email: row.email, name: row.name, role: row.role, totp_enabled: row.totp_enabled, sessionId: row.sid };
  // Require 2FA: members without it can only reach their own account endpoints and the Settings page where they enroll.
  if (settings.require_2fa && !row.totp_enabled && row.role !== 'viewer' && !req.url.startsWith('/api/admin/auth/') && !(req.method === 'GET' && req.url.split('?')[0] === '/api/admin/settings'))
    return reply.code(403).send({ error: '2fa_required', message: 'Set up two-factor authentication in Settings first' });
  if (req.method !== 'GET' && row.role === 'viewer' && !req.url.startsWith('/api/admin/auth/'))
    return reply.code(403).send({ error: 'read_only', message: 'Viewers cannot make changes' });
  // Touch at most once a minute.
  void q1(`update sessions set last_seen = now() where id = $1 and last_seen < now() - interval '1 minute'`, [row.sid]);
  void q1(`update admin_users set last_active = now() where id = $1 and (last_active is null or last_active < now() - interval '1 minute')`, [row.id]);
}

export function ownerOnly(req: FastifyRequest, reply: FastifyReply) {
  if (req.admin?.role !== 'owner') { reply.code(403).send({ error: 'owner_only', message: 'Only an Owner can do this' }); return false; }
  return true;
}

export class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export const bad = (msg: string) => new HttpError(400, msg);
export const notFound = (what = 'Not found') => new HttpError(404, what);

// ---------- time ranges ----------
const RANGES: Record<string, { ms: number; bucket: string; bucketMs: number }> = {
  '15m': { ms: 15 * 60e3, bucket: '1 minute', bucketMs: 60e3 },
  '1h': { ms: 3600e3, bucket: '1 minute', bucketMs: 60e3 },
  '24h': { ms: 24 * 3600e3, bucket: '1 hour', bucketMs: 3600e3 },
  '7d': { ms: 7 * 86400e3, bucket: '6 hours', bucketMs: 6 * 3600e3 },
  '30d': { ms: 30 * 86400e3, bucket: '1 day', bucketMs: 86400e3 },
};

export interface Range { from: Date; to: Date; prevFrom: Date; bucket: string; bucketMs: number; label: string }
export function parseRange(qs: any): Range {
  let to = new Date(), from: Date, label = qs.range ?? '24h';
  if (qs.from && qs.to) {
    from = new Date(qs.from); to = new Date(qs.to);
    if (isNaN(+from) || isNaN(+to) || from >= to) throw bad('Invalid custom range');
    label = 'custom';
  } else {
    const r = RANGES[label] ?? RANGES['24h'];
    from = new Date(+to - r.ms);
  }
  const span = +to - +from;
  const pick = Object.values(RANGES).find((r) => span <= r.ms * 1.01) ?? RANGES['30d'];
  return { from, to, prevFrom: new Date(+from - span), bucket: pick.bucket, bucketMs: pick.bucketMs, label };
}

/** Fill missing buckets so charts get a continuous series. */
export function fill<T extends { t: Date | string }>(rows: T[], r: Range, empty: Omit<T, 't'>): (T & { t: string })[] {
  const by = new Map(rows.map((x) => [new Date(x.t).getTime(), x]));
  const out: any[] = [];
  const start = Math.floor(+r.from / r.bucketMs) * r.bucketMs;
  for (let t = start; t <= +r.to; t += r.bucketMs) out.push({ ...empty, ...(by.get(t) ?? {}), t: new Date(t).toISOString() });
  return out;
}

/** `date_bin` origin aligned to the epoch so JS bucket math matches SQL. */
export const BIN = (b: string) => `date_bin('${b}'::interval, at, timestamptz '1970-01-01')`;
