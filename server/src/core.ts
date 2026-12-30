// Shared infrastructure: config, Postgres, Redis, crypto, settings, audit.
import pg from 'pg';
import { Redis } from 'ioredis';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`Missing env ${k}`);
  return v;
};

/** TRUST_PROXY: empty = no proxy (use the socket address), else the proxy IPs/CIDRs. Never `true`: that trusts any X-Forwarded-For. */
export function parseTrustProxy(v: string): false | string[] {
  v = v.trim();
  if (!v || v === 'false') return false;
  if (v === 'true') throw new Error('TRUST_PROXY=true would trust a spoofed X-Forwarded-For; give the proxy IP instead (e.g. 127.0.0.1)');
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}

export const config = {
  port: Number(env('PORT', '4000')),
  databaseUrl: env('DATABASE_URL'),
  redisUrl: env('REDIS_URL'),
  masterKey: env('MASTER_KEY'),
  cookieSecure: env('COOKIE_SECURE', 'false') === 'true',
  trustProxy: parseTrustProxy(env('TRUST_PROXY', '')),
};
if (!/^[0-9a-f]{64}$/i.test(config.masterKey)) throw new Error('MASTER_KEY must be 64 hex chars (openssl rand -hex 32)');

pg.types.setTypeParser(1700, Number); // numeric -> number
pg.types.setTypeParser(20, Number);   // bigint -> number (counts fit in 2^53)
export const db = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
export const q = async <T = any>(sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as T[];
export const q1 = async <T = any>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0];

export const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
export const newRedis = () => new Redis(config.redisUrl); // for blocking reads / subscribers

export async function migrate() {
  // API and worker start together: one lock so they don't both create the same tables on a fresh database.
  // Transaction-scoped lock: freed at commit/rollback, so it also works behind a pooler (PgBouncer) that
  // may send an unlock to a different server connection. (7210002 was a session lock that leaked there.)
  const c = await db.connect();
  const locked = async (fn: () => Promise<unknown>) => {
    await c.query('begin');
    try { await c.query('select pg_advisory_xact_lock(7210003)'); await fn(); await c.query('commit'); }
    catch (e) { await c.query('rollback').catch(() => {}); throw e; }
  };
  try {
    await locked(() => c.query(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')));
    // second step runs on pool connections, so it needs the tables committed first; the lock still makes it run once
    await locked(async () => {
      // backfill keys saved before secret_hash existed; an existing duplicate keeps null (allowed by the unique index)
      for (const k of await q('select id, secret_enc from provider_keys where secret_hash is null'))
        await q('update provider_keys set secret_hash=$2 where id=$1', [k.id, secretHash(decrypt(k.secret_enc))]).catch(() => {});
      await seedDefaults(); // built-in alert rules seeded once
    });
  } finally { c.release(); }
}

// ---------- crypto ----------
const mk = Buffer.from(config.masterKey, 'hex');
export function encrypt(plain: string) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', mk, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
export function decrypt(blob: string) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', mk, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
export const secretHash = (secret: string) => crypto.createHmac('sha256', mk).update(secret).digest('hex');
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// Async scrypt runs on the libuv thread pool, so login attempts can't stall the event loop that also serves /v1.
const scrypt = (pw: string, salt: Buffer) => new Promise<Buffer>((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? no(e) : ok(k))));
export async function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt)).toString('hex')}`;
}
// Unknown accounts are checked against this, so the response time doesn't reveal which emails exist.
const DUMMY_HASH = `${'0'.repeat(32)}:${'0'.repeat(128)}`;
export async function verifyPassword(pw: string, stored: string | null | undefined) {
  const [salt, hash] = (stored || DUMMY_HASH).split(':');
  const a = await scrypt(pw, Buffer.from(salt, 'hex'));
  return crypto.timingSafeEqual(a, Buffer.from(hash, 'hex')) && !!stored;
}

/**
 * Failed-login brake shared by every API copy (Redis): 10 attempts per IP and 20 per account per 15 min.
 * Counted before the password check, so parallel guesses can't slip past it. Returns false when over the limit.
 */
export async function loginAllowed(scope: 'admin' | 'portal', ip: string, account: string) {
  const ipKey = `lf:${scope}:ip:${ip}`, acctKey = `lf:${scope}:acct:${account.trim().toLowerCase()}`;
  const r = await redis.multi().incr(ipKey).expire(ipKey, 900, 'NX').incr(acctKey).expire(acctKey, 900, 'NX').exec();
  return Number(r?.[0]?.[1]) <= 10 && Number(r?.[2]?.[1]) <= 20;
}
export const loginSucceeded = (scope: 'admin' | 'portal', ip: string, account: string) =>
  redis.del(`lf:${scope}:ip:${ip}`, `lf:${scope}:acct:${account.trim().toLowerCase()}`);

// RFC 6238 TOTP (SHA-1, 30 s, 6 digits) so any authenticator app works.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => [...crypto.randomBytes(20)].map((b) => B32[b % 32]).join('');
function totpAt(secret: string, step: number) {
  let bits = '';
  for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export function verifyTotp(secret: string, code: string) {
  const step = Math.floor(Date.now() / 30000);
  return [-1, 0, 1].some((d) => totpAt(secret, step + d) === code);
}
export { totpAt as _totpAt };
/** verifyTotp plus replay protection: each code (time step) works only once per user. */
export async function useTotp(userId: number, secret: string, code: string) {
  const step = Math.floor(Date.now() / 30000);
  const d = [-1, 0, 1].find((x) => totpAt(secret, step + x) === code);
  if (d === undefined) return false;
  return (await redis.set(`totp:${userId}:${step + d}`, '1', 'EX', 120, 'NX')) === 'OK';
}

// ---------- settings ----------
export const DEFAULT_SETTINGS: Record<string, unknown> = {
  workspace_name: 'Relay',
  require_2fa: false,
  ip_allowlist: [] as string[],
  store_bodies: false,
  retention_days: 30,
  default_markup_pct: 0,
  currency: 'USD',
  probe_interval_s: 60,
  probe_model: 'liquid/lfm-3-1.7b:free',
  probe_models: {} as Record<string, string>, // per provider; empty = provider default
  failure_threshold: 3,
  failure_window_s: 60,
  cooldown_base_s: 30,
  cooldown_max_s: 900,
  traffic_paused: false,
  public_base_url: '',
};
export async function getSettings(): Promise<Record<string, any>> {
  const rows = await q<{ key: string; value: unknown }>('select key, value from settings');
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}
export async function setSettings(patch: Record<string, unknown>) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    await q('insert into settings(key,value) values($1,$2) on conflict(key) do update set value=excluded.value', [k, JSON.stringify(v)]);
  }
  if ('traffic_paused' in patch) await redis.set('relay:paused', patch.traffic_paused ? '1' : '0');
}

export const audit = (actor: string, action: string, target = '') =>
  q('insert into audit_log(actor,action,target) values($1,$2,$3)', [actor, action, target]);

export const BUILTIN_RULES = [
  { type: 'key_revoked', name: 'Key invalid or revoked', severity: 'critical', threshold: null, window_min: 0 },
  { type: 'key_no_credits', name: 'Key out of credits', severity: 'critical', threshold: null, window_min: 0 },
  { type: 'key_exhausted', name: 'Free daily limit reached', severity: 'warning', threshold: null, window_min: 0 },
  { type: 'key_rate_limited', name: 'Key rate-limited repeatedly', severity: 'warning', threshold: 3, window_min: 10 },
  { type: 'model_disabled', name: 'Model unavailable on key', severity: 'warning', threshold: null, window_min: 0 },
  { type: 'route_exhausted', name: 'Route exhausted', severity: 'critical', threshold: 1, window_min: 5 },
  { type: 'pool_capacity', name: 'Pool capacity low', severity: 'warning', threshold: 30, window_min: 0 },
  { type: 'error_rate', name: 'Error-rate spike', severity: 'warning', threshold: 5, window_min: 5 },
  { type: 'latency_p95', name: 'Latency spike', severity: 'warning', threshold: 4000, window_min: 5 },
  { type: 'key_budget', name: 'Key budget near cap', severity: 'warning', threshold: 90, window_min: 0 },
  { type: 'client_quota', name: 'Client quota nearly exhausted', severity: 'info', threshold: 80, window_min: 0 },
  { type: 'monitor_down', name: 'Health monitor stopped', severity: 'critical', threshold: 3, window_min: 0 },
];

async function seedDefaults() {
  const have = await q1<{ n: number }>('select count(*)::int n from alert_rules where builtin');
  if (have.n === 0) {
    for (const r of BUILTIN_RULES)
      await q('insert into alert_rules(type,name,severity,threshold,window_min,builtin) values($1,$2,$3,$4,$5,true)', [r.type, r.name, r.severity, r.threshold, r.window_min]);
  }
  const s = await getSettings();
  await redis.set('relay:paused', s.traffic_paused ? '1' : '0');
}

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);
export const nextUtcMidnight = (d = new Date()) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
export const utcMonth = (d = new Date()) => d.toISOString().slice(0, 7);
