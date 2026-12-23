// Live key state lives in Redis (hash `keystate`), shared by every gateway copy
// and the health worker. Every change is appended to `stream:events` (persisted
// by the worker) and published on `keystate` (pushed to the dashboard over SSE).
import { redis } from './core.ts';
import type { Classified } from './providers/types.ts';

export type KeyStateName = 'healthy' | 'cooling' | 'probing' | 'exhausted' | 'removed' | 'paused';
export interface KeyState { s: KeyStateName; reason?: string; at: number; until?: number; step?: number }
export const IN_POOL: KeyStateName[] = ['healthy'];

export interface BreakerSettings { failure_threshold: number; cooldown_base_s: number; cooldown_max_s: number }

export const cooldownMs = (step: number, s: BreakerSettings) => Math.min(s.cooldown_base_s * 2 ** step, s.cooldown_max_s) * 1000;

/** Pure decision: what an error does to a key. null = no state change. */
export function decide(err: Classified, cur: KeyState | undefined, recentFailures: number, s: BreakerSettings, now = Date.now()): Omit<KeyState, 'at'> | null {
  const nextStep = cur && (cur.s === 'cooling' || cur.s === 'probing') ? (cur.step ?? 0) + 1 : 0;
  switch (err.cls) {
    case 'auth': return { s: 'removed', reason: 'invalid_key' };
    case 'credits': return { s: 'removed', reason: 'no_credits' };
    case 'daily_exhausted': return { s: 'exhausted', reason: 'daily_limit', until: err.untilMs };
    case 'rate_limit': {
      // First hit: trust the provider's reset time. Repeated hits: never shorter than the doubling backoff.
      const backoff = now + cooldownMs(nextStep, s);
      const reset = err.untilMs && err.untilMs > now ? Math.max(err.untilMs, now + 1000) : 0;
      const until = nextStep === 0 && reset ? reset : Math.max(reset, backoff);
      return { s: 'cooling', reason: 'rate_limited', until, step: nextStep };
    }
    case 'provider':
      return recentFailures >= s.failure_threshold ? { s: 'cooling', reason: 'failures', until: now + cooldownMs(nextStep, s), step: nextStep } : null;
    default: return null; // upstream, model, client: key is not at fault
  }
}

export async function getStates(): Promise<Map<number, KeyState>> {
  const all = await redis.hgetall('keystate');
  return new Map(Object.entries(all).map(([k, v]) => [Number(k), JSON.parse(v)]));
}
export async function getState(id: number): Promise<KeyState | undefined> {
  const v = await redis.hget('keystate', String(id));
  return v ? JSON.parse(v) : undefined;
}

export async function setState(id: number, next: Omit<KeyState, 'at'>) {
  const cur = await getState(id);
  const st: KeyState = { ...next, at: Date.now() };
  await redis.hset('keystate', String(id), JSON.stringify(st));
  if (cur?.s === st.s && cur?.reason === st.reason) return st;
  const ev = { kind: 'state', keyId: id, from: cur?.s ?? null, to: st.s, reason: st.reason ?? null, until: st.until ?? null, at: st.at };
  await redis.xadd('stream:events', 'MAXLEN', '~', '100000', '*', 'e', JSON.stringify(ev));
  await redis.publish('keystate', JSON.stringify(ev));
  return st;
}

/** Count a provider failure in a fixed 60 s-style window and return the count. */
export async function countFailure(id: number, windowS: number) {
  const k = `kf:${id}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, windowS);
  return n;
}

export async function applyError(id: number, err: Classified, s: BreakerSettings & { failure_window_s: number }) {
  if (err.cls === 'model') return; // handled by disableModel
  const fails = err.cls === 'provider' ? await countFailure(id, s.failure_window_s) : 0;
  const next = decide(err, await getState(id), fails, s);
  if (next) await setState(id, next);
}

export async function disableModel(id: number, model: string, reason: string) {
  if (await redis.sadd(`kdm:${id}`, model)) {
    const ev = { kind: 'model_disabled', keyId: id, model, reason, at: Date.now() };
    await redis.xadd('stream:events', 'MAXLEN', '~', '100000', '*', 'e', JSON.stringify(ev));
  }
}
