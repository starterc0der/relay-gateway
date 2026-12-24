// Health checker: free key checks on a timer, a 1-token probe when a key
// leaves cooldown, daily-limit resets, and the monitor heartbeat.
import { q, redis, decrypt, getSettings, utcDay, nextUtcMidnight } from '../core.ts';
import { getStates, setState, decide, type KeyState } from '../keystate.ts';
import { adapter } from '../providers/index.ts';
import { isFreeModel } from '../router.ts';
import type { Classified } from '../providers/types.ts';

const lastCheck = new Map<number, number>();
const busy = new Set<number>();

async function record(keyId: number, kind: 'check' | 'probe', ok: boolean, latencyMs: number, status: number, detail?: string) {
  await q('insert into probe_results(key_id,kind,ok,latency_ms,status,detail) values($1,$2,$3,$4,$5,$6)', [keyId, kind, ok, latencyMs, status, detail ?? null]);
}

/** Free check (no tokens). Updates quota info and catches revoked / empty keys. */
export async function checkKey(k: any, st: KeyState | undefined, settings: any) {
  const res = await adapter(k.provider).checkKey(decrypt(k.secret_enc));
  lastCheck.set(k.id, Date.now());
  await record(k.id, 'check', res.ok, res.latencyMs, res.status, res.error?.message);
  if (!res.ok) {
    // Only auth/credit answers say something about the key; network or burst limits do not.
    if (res.error && (res.error.cls === 'auth' || res.error.cls === 'credits')) await setState(k.id, decide(res.error, st, 0, settings)!);
    return res;
  }
  const meta = { ...k.meta, freeDaily: res.freeDaily ?? k.meta?.freeDaily, creditsRemaining: res.creditsRemaining, isFreeTier: res.isFreeTier, lastCheckAt: new Date().toISOString(), lastCheckMs: res.latencyMs };
  await q('update provider_keys set meta=$2 where id=$1', [k.id, meta]);
  if (res.freeDaily) {
    // Provider's count is account-wide; never let our local count lag behind it.
    const key = `fd:${k.id}:${utcDay()}`;
    const local = Number(await redis.get(key)) || 0;
    if (res.freeDaily.used > local) await redis.set(key, res.freeDaily.used, 'EX', 2 * 86400);
  }
  const s = st?.s ?? 'healthy';
  if (k.tier === 'free' && res.freeDaily && res.freeDaily.remaining <= 0 && s === 'healthy')
    await setState(k.id, { s: 'exhausted', reason: 'daily_limit', until: nextUtcMidnight() });
  else if (k.tier === 'paid' && res.creditsRemaining != null && res.creditsRemaining <= 0 && s === 'healthy')
    await setState(k.id, { s: 'removed', reason: 'no_credits' });
  else if (s === 'exhausted' && (!res.freeDaily || res.freeDaily.remaining > 0) && (!st?.until || st.until <= Date.now()))
    await setState(k.id, { s: 'healthy', reason: 'daily_reset' });
  return res;
}

/** One real 1-token request. Pass -> healthy; fail -> cooling with a doubled wait. */
export async function probeKey(k: any, st: KeyState | undefined, settings: any) {
  const model = adapter(k.provider).probeModel ?? (settings.probe_model as string);
  await setState(k.id, { s: 'probing', reason: 'cooldown_ended', step: st?.step ?? 0 });
  if (isFreeModel(k.provider, model)) await redis.pipeline().incr(`fd:${k.id}:${utcDay()}`).expire(`fd:${k.id}:${utcDay()}`, 2 * 86400).exec();
  const r = await adapter(k.provider).probe(decrypt(k.secret_enc), model);
  await record(k.id, 'probe', r.ok, r.latencyMs, r.status, r.error?.message);
  if (r.ok) return setState(k.id, { s: 'healthy', reason: 'probe_ok' });
  const err = r.error as Classified;
  if (err.cls === 'upstream' || err.cls === 'model' || err.cls === 'client') {
    // The probe model itself is unavailable; fall back to the free key check.
    const c = await adapter(k.provider).checkKey(decrypt(k.secret_enc));
    await record(k.id, 'check', c.ok, c.latencyMs, c.status, c.error?.message);
    if (c.ok) return setState(k.id, { s: 'healthy', reason: 'check_ok' });
  }
  const cur = { s: 'probing' as const, step: st?.step ?? 0, at: Date.now() };
  const next = decide(err.cls === 'upstream' || err.cls === 'model' || err.cls === 'client' ? { ...err, cls: 'provider' } : err, cur, Infinity, settings);
  return setState(k.id, next ?? { s: 'cooling', reason: 'probe_failed', until: Date.now() + settings.cooldown_base_s * 1000, step: (st?.step ?? 0) + 1 });
}

async function guarded(id: number, fn: () => Promise<unknown>) {
  if (busy.has(id)) return;
  if (!(await redis.set(`lock:probe:${id}`, '1', 'EX', 30, 'NX'))) return; // another worker copy has it
  busy.add(id);
  try { await fn(); } catch (e: any) { console.error('health', id, e.message); } finally { busy.delete(id); await redis.del(`lock:probe:${id}`); }
}

export async function healthTick() {
  await redis.set('hb:health', String(Date.now()));
  const settings = await getSettings();
  const keys = await q('select * from provider_keys');
  const states = await getStates();
  const now = Date.now();
  const interval = settings.probe_interval_s * 1000;
  for (const k of keys) {
    let st = states.get(k.id);
    if (!st) { st = await setState(k.id, { s: k.status === 'paused' || k.status === 'removed' ? k.status : 'healthy', reason: 'seeded' }); }
    if (st.s === 'paused' || st.s === 'removed' || st.s === 'probing') continue;
    if (st.s === 'cooling' && (st.until ?? 0) <= now) { void guarded(k.id, () => probeKey(k, st, settings)); continue; }
    if (st.s === 'exhausted' && (st.until ?? 0) <= now) { void guarded(k.id, () => checkKey(k, st, settings)); continue; }
    if (st.s === 'cooling' || st.s === 'exhausted') continue;
    // Spread checks across the interval: first check at a random offset.
    if (!lastCheck.has(k.id)) lastCheck.set(k.id, now - Math.random() * interval);
    if (now - lastCheck.get(k.id)! >= interval) { lastCheck.set(k.id, now); void guarded(k.id, () => checkKey(k, st, settings)); }
  }
  // A stuck 'probing' state (worker crashed mid-probe) goes back to cooling.
  for (const [id, st] of states) if (st.s === 'probing' && now - st.at > 120_000) await setState(id, { s: 'cooling', reason: 'probe_stuck', until: now, step: st.step });
}

export async function deleteKeyState(id: number) {
  await redis.hdel('keystate', String(id));
  await redis.del(`kdm:${id}`, `kf:${id}`);
  lastCheck.delete(id);
}

