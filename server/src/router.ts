// Turns a virtual model into an ordered list of (target, keys) to try.
// Pure function so the dashboard's Simulate button and tests use the same logic.
import type { KeyRow, RouteRow, TargetRow, Price } from './cache.ts';
import type { KeyState } from './keystate.ts';
import { providers } from './providers/index.ts';

export interface PlanInput {
  route: RouteRow;
  keys: KeyRow[];
  states: Map<number, KeyState>;
  disabled: Map<number, Set<string>>;
  freeUsed: Map<number, number>;   // free-model requests today per key
  latency: Map<number, number>;    // recent latency per key (ms)
  prices: Map<string, Price>;
  rr: number;                      // round-robin counter for this request
  random?: () => number;
}
export interface Skip { keyId: number; label: string; reason: string }
export interface PlanStep { target: TargetRow; keys: KeyRow[]; skipped: Skip[] }

export const isFreeModel = (provider: string, model: string) => providers[provider]?.isFreeModel?.(model) ?? false;

export function plan(i: PlanInput): PlanStep[] {
  const rnd = i.random ?? Math.random;
  let targets = [...i.route.targets].sort((a, b) => a.position - b.position);
  if (i.route.strategy === 'cost') {
    const p = (t: TargetRow) => { const x = i.prices.get(`${t.provider}/${t.model}`); return x ? x.in + x.out : Infinity; };
    targets = targets.sort((a, b) => p(a) - p(b));
  }
  return targets.map((t) => {
    const skipped: Skip[] = [];
    const ok = i.keys.filter((k) => {
      if (k.provider !== t.provider) return false;
      const skip = (reason: string) => (skipped.push({ keyId: k.id, label: k.label, reason }), false);
      if (t.key_tier !== 'any' && k.tier !== t.key_tier) return false;
      if (t.key_tag && !k.tags.includes(t.key_tag)) return false;
      // A free key has no credits: a paid model would 402 and wrongly remove it.
      if (k.tier === 'free' && !isFreeModel(t.provider, t.model)) return false;
      const st = i.states.get(k.id)?.s ?? 'healthy';
      if (st !== 'healthy') return skip(st);
      if (i.disabled.get(k.id)?.has(t.model)) return skip('model disabled on key');
      if (isFreeModel(t.provider, t.model) && (i.freeUsed.get(k.id) ?? 0) >= k.freeLimit) return skip('free daily limit reached');
      return true;
    });
    return { target: t, keys: order(ok, i.route.strategy, i.rr, i.latency, rnd), skipped };
  });
}

const rotate = <T,>(a: T[], n: number) => (a.length ? [...a.slice(n % a.length), ...a.slice(0, n % a.length)] : a);

function order(keys: KeyRow[], strategy: string, rr: number, latency: Map<number, number>, rnd: () => number): KeyRow[] {
  switch (strategy) {
    case 'round_robin': return rotate([...keys].sort((a, b) => a.id - b.id), rr);
    case 'weighted': {
      // Weighted shuffle: pick by weight without replacement.
      const pool = [...keys], out: KeyRow[] = [];
      while (pool.length) {
        const total = pool.reduce((s, k) => s + Math.max(k.weight, 0.0001), 0);
        let x = rnd() * total, j = 0;
        while ((x -= Math.max(pool[j].weight, 0.0001)) > 0 && j < pool.length - 1) j++;
        out.push(pool.splice(j, 1)[0]);
      }
      return out;
    }
    case 'latency': return [...keys].sort((a, b) => (latency.get(a.id) ?? 0) - (latency.get(b.id) ?? 0));
    default: {
      // priority (and cost, inside a target): lowest priority number first, round robin among equals
      const groups = new Map<number, KeyRow[]>();
      for (const k of [...keys].sort((a, b) => a.id - b.id)) groups.set(k.priority, [...(groups.get(k.priority) ?? []), k]);
      return [...groups.keys()].sort((a, b) => a - b).flatMap((p) => rotate(groups.get(p)!, rr));
    }
  }
}
