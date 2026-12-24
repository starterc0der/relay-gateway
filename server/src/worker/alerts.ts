// Alert engine. Alerts are stored and shown in the dashboard only; nothing is
// sent to external channels (by design for now).
import { q, q1, redis, utcMonth } from '../core.ts';

export interface OpenArgs { type: string; title: string; detail?: string; action?: string; subjectType: string; subjectId: string; severity?: string }

const ACTIONS: Record<string, string> = {
  key_revoked: 'The key was revoked or is invalid. Create a new key at the provider, use Rotate key, then Restore to pool.',
  key_no_credits: 'Add credits at the provider (or switch this key to free models), then Restore to pool.',
  key_exhausted: 'Nothing to do: the key returns automatically after the daily reset (UTC midnight). Add more free keys if this happens often.',
  key_rate_limited: 'The key keeps hitting rate limits. Spread traffic with round robin or add more keys to this route.',
  model_disabled: 'The model is not available for this key (removed, or blocked by the account\'s privacy settings). Fix it, then re-enable the model on the key.',
  route_exhausted: 'Every key in this route failed. Add keys, or add another model to the fallback chain.',
  pool_capacity: 'Few keys are live. Check removed and cooling keys, or add keys.',
  error_rate: 'Check the Request Logs for the failing upstream and the provider status page.',
  latency_p95: 'Check which model is slow in Usage and consider reordering the fallback chain.',
  key_budget: 'Raise the key\'s monthly budget or add keys.',
  client_quota: 'Contact the client or raise their quota.',
  monitor_down: 'The health worker stopped sending heartbeats. Restart the worker process.',
  metric: 'Review the metric in Usage & Analytics.',
};

async function rule(type: string) {
  return q1('select * from alert_rules where type = $1 and builtin order by id limit 1', [type]);
}

export async function openAlert(a: OpenArgs, ruleRow?: any) {
  const r = ruleRow ?? (await rule(a.type));
  if (r && !r.enabled) return;
  const dedupe = `${a.type}:${a.subjectType}:${a.subjectId}${r && !r.builtin ? `:${r.id}` : ''}`;
  const entry = JSON.stringify([{ at: new Date().toISOString(), text: a.title }]);
  await q(
    `insert into alerts(rule_id,type,severity,title,detail,action,subject_type,subject_id,dedupe_key,timeline)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
     on conflict (dedupe_key) where status <> 'resolved'
     do update set timeline = case when alerts.title = excluded.title then alerts.timeline else alerts.timeline || excluded.timeline end,
                   title = excluded.title, detail = excluded.detail`,
    [r?.id ?? null, a.type, a.severity ?? r?.severity ?? 'warning', a.title, a.detail ?? '', a.action ?? ACTIONS[a.type] ?? '', a.subjectType, a.subjectId, dedupe, entry],
  );
}

export async function resolveAlerts(where: { types: string[]; subjectType: string; subjectId: string }, note: string) {
  await q(
    `update alerts set status='resolved', resolved_at=now(), resolved_by='system',
       timeline = timeline || jsonb_build_array(jsonb_build_object('at', now(), 'text', $4::text))
     where status <> 'resolved' and type = any($1) and subject_type = $2 and subject_id = $3`,
    [where.types, where.subjectType, where.subjectId, note],
  );
}

const KEY_TYPES = ['key_revoked', 'key_no_credits', 'key_exhausted', 'key_rate_limited'];

/** React to a key-state / model / route event from the gateway or health worker. */
export async function onEvent(ev: any) {
  if (ev.kind === 'state') {
    const k = await q1('select label, provider from provider_keys where id=$1', [ev.keyId]);
    if (!k) return;
    const sid = String(ev.keyId);
    if (ev.to === 'healthy') return resolveAlerts({ types: KEY_TYPES, subjectType: 'key', subjectId: sid }, `${k.label} back in the live pool`);
    if (ev.to === 'removed' && ev.reason === 'invalid_key')
      return openAlert({ type: 'key_revoked', subjectType: 'key', subjectId: sid, title: `${k.label} invalid or revoked. Removed from live pool`, detail: `The provider rejected ${k.label} with an authentication error. Relay removed it from the live pool; it is never retried automatically.` });
    if (ev.to === 'removed' && ev.reason === 'no_credits')
      return openAlert({ type: 'key_no_credits', subjectType: 'key', subjectId: sid, title: `${k.label} out of credits. Removed from live pool`, detail: `The provider returned an insufficient-credits error for ${k.label}.` });
    if (ev.to === 'exhausted') {
      const until = ev.until ? new Date(ev.until).toISOString().slice(11, 16) + ' UTC' : 'the daily reset';
      return openAlert({ type: 'key_exhausted', subjectType: 'key', subjectId: sid, title: `${k.label} reached its free daily limit. Back at ${until}`, detail: `OpenRouter's free-model daily request cap for this key's account is used up. Relay rests the key until ${until} and serves traffic from other keys.` });
    }
    if (ev.to === 'cooling') {
      const r = await rule('key_rate_limited');
      if (!r?.enabled) return;
      const n = await q1<{ n: number }>(`select count(*)::int n from key_state_events where key_id=$1 and to_state='cooling' and at > now() - make_interval(mins => $2)`, [ev.keyId, r.window_min]);
      if (n.n >= Number(r.threshold ?? 3))
        return openAlert({ type: 'key_rate_limited', subjectType: 'key', subjectId: sid, title: `${k.label} cooled down ${n.n}× in ${r.window_min} min`, detail: `Last reason: ${ev.reason}.` }, r);
    }
    return;
  }
  if (ev.kind === 'model_disabled') {
    const k = await q1('select label from provider_keys where id=$1', [ev.keyId]);
    return openAlert({ type: 'model_disabled', subjectType: 'key', subjectId: `${ev.keyId}:${ev.model}`, title: `${ev.model} unavailable on ${k?.label ?? ev.keyId}`, detail: ev.reason });
  }
  if (ev.kind === 'route_exhausted')
  {
    // the last error says why: a slow model or busy hosts are not a key problem, so don't tell the operator to add keys
    const hostBusy = ev.cls === 'upstream' || ev.cls === 'model';
    const [why, detail] = ev.timedOut
      ? ['out of time', `A request to '${ev.route}' got 503: the route's time limit ran out while a model was still answering, before the rest of the fallback chain could be tried. Your keys are fine. Raise the route Timeout, or put faster models first.`]
      : hostBusy
        ? ['model hosts busy', `A request to '${ev.route}' got 503: every model it tried was busy or unavailable at the host. Your keys are fine. Raise Max attempts so more of the chain is tried, or add models from other hosts.`]
        : ['no healthy key could answer', `A client request to '${ev.route}' failed on every key in the fallback chain and got 503 route_exhausted.`];
    return openAlert({ type: 'route_exhausted', subjectType: 'route', subjectId: ev.route, title: `Route ${ev.route} exhausted: ${why}`, detail });
  }
}

// ---------- metrics for threshold rules ----------
export async function metricValue(metric: string, scope: string, windowMin: number): Promise<{ value: number | null; n: number }> {
  const [kind, id] = scope === 'all' ? ['all', ''] : [scope.split(':')[0], scope.slice(scope.indexOf(':') + 1)];
  const col: Record<string, string> = { client: 'client_id::text', model: 'model', key: 'key_id::text', route: 'route' };
  const filter = kind === 'all' || !col[kind] ? '' : `and ${col[kind]} = $2`;
  const params: unknown[] = [windowMin]; if (filter) params.push(id);
  const r = await q1(
    `select count(*)::int n,
       count(*) filter (where status='failed')::float / nullif(count(*),0) * 100 error_rate,
       count(*) filter (where status='failed_over')::float / nullif(count(*),0) * 100 failover_rate,
       percentile_cont(0.95) within group (order by latency_ms) filter (where status <> 'failed') p95
     from usage_events where at > now() - make_interval(mins => $1) ${filter}`, params);
  const value = metric === 'error_rate' ? r.error_rate : metric === 'failover_rate' ? r.failover_rate : metric === 'latency_p95' ? r.p95 : metric === 'requests' ? r.n : null;
  return { value: value == null ? null : Number(value), n: r.n };
}

const cmp = (op: string, v: number, t: number) => (op === 'lt' ? v < t : v > t);
const fmtMetric = (m: string, v: number) => (m === 'latency_p95' ? `${(v / 1000).toFixed(2)}s` : m === 'requests' ? `${Math.round(v)}` : `${v.toFixed(1)}%`);
const METRIC_NAME: Record<string, string> = { error_rate: 'Error rate', failover_rate: 'Failover rate', latency_p95: 'p95 latency', requests: 'Requests' };

/** Periodic evaluation of condition-based rules. Opens and auto-resolves. */
export async function evaluate() {
  const rules = await q('select * from alert_rules where enabled');
  const byType = new Map(rules.filter((r) => r.builtin).map((r) => [r.type, r]));

  // Pool capacity
  const pc = byType.get('pool_capacity');
  if (pc) {
    const all = await redis.hgetall('keystate');
    const states = Object.values(all).map((v) => JSON.parse(v).s);
    const total = states.filter((s) => s !== 'paused').length;
    const healthy = states.filter((s) => s === 'healthy').length;
    const pct = total ? (healthy / total) * 100 : 100;
    if (total && pct < Number(pc.threshold)) await openAlert({ type: 'pool_capacity', subjectType: 'pool', subjectId: 'all', title: `Pool capacity ${Math.round(pct)}% (${healthy} of ${total} keys live)` }, pc);
    else await resolveAlerts({ types: ['pool_capacity'], subjectType: 'pool', subjectId: 'all' }, 'Pool capacity recovered');
  }

  // Threshold metric rules: builtin error_rate / latency_p95 and custom 'metric' rules
  for (const r of rules.filter((r) => r.type === 'error_rate' || r.type === 'latency_p95' || r.type === 'metric')) {
    const metric = r.type === 'metric' ? r.metric : r.type;
    const scope = r.type === 'metric' ? r.scope : 'all';
    const { value, n } = await metricValue(metric, scope, r.window_min);
    const sid = r.type === 'metric' ? `${r.id}` : 'all';
    const st = r.type === 'metric' ? 'rule' : 'pool';
    const firing = value != null && (metric === 'requests' || n >= 10) && cmp(r.op, value, Number(r.threshold));
    if (firing) await openAlert({ type: r.type, subjectType: st, subjectId: sid, title: `${r.type === 'metric' ? r.name + ': ' : ''}${METRIC_NAME[metric]} ${fmtMetric(metric, value!)} over ${r.window_min} min${scope !== 'all' ? ` (${scope})` : ''}`, severity: r.severity }, r);
    else if (value != null || n === 0) await resolveAlerts({ types: [r.type], subjectType: st, subjectId: sid }, 'Back under threshold');
  }

  // Route exhausted: resolve when the route served without a 503 for the window
  const re = byType.get('route_exhausted');
  const openRoutes = await q(`select subject_id from alerts where type='route_exhausted' and status <> 'resolved'`);
  for (const { subject_id } of openRoutes) {
    const r = await q1<{ n: number }>(`select count(*)::int n from usage_events where route=$1 and http_status=503 and at > now() - make_interval(mins => $2)`, [subject_id, re?.window_min ?? 5]);
    if (r.n === 0) await resolveAlerts({ types: ['route_exhausted'], subjectType: 'route', subjectId: subject_id }, 'Route serving again');
  }

  // Key monthly budget
  const kb = byType.get('key_budget');
  if (kb) {
    const rows = await q(`select k.id, k.label, k.monthly_budget, coalesce(sum(u.cost),0) spend from provider_keys k
      left join usage_events u on u.key_id = k.id and u.at >= date_trunc('month', now()) where k.monthly_budget > 0 group by k.id`);
    for (const k of rows) {
      const pct = (k.spend / k.monthly_budget) * 100;
      if (pct >= Number(kb.threshold)) await openAlert({ type: 'key_budget', subjectType: 'key', subjectId: String(k.id), title: `${k.label} at ${Math.round(pct)}% of its $${k.monthly_budget} monthly budget` }, kb);
      else await resolveAlerts({ types: ['key_budget'], subjectType: 'key', subjectId: String(k.id) }, 'Under budget threshold');
    }
  }

  // Client quota
  const cq = byType.get('client_quota');
  if (cq) {
    const clients = await q('select id, name, monthly_token_quota from clients where monthly_token_quota > 0');
    for (const c of clients) {
      const used = Number(await redis.get(`quota:${c.id}:${utcMonth()}`)) || 0;
      const pct = (used / c.monthly_token_quota) * 100;
      if (pct >= Number(cq.threshold)) await openAlert({ type: 'client_quota', subjectType: 'client', subjectId: String(c.id), title: `${c.name} at ${Math.round(pct)}% of monthly token quota` }, cq);
      else await resolveAlerts({ types: ['client_quota'], subjectType: 'client', subjectId: String(c.id) }, 'Quota usage back under threshold');
    }
  }
}

/** Runs in the API process so it still fires when the worker is down. */
export async function checkMonitor() {
  const r = await rule('monitor_down');
  if (!r?.enabled) return;
  const hb = await redis.get('hb:health');
  const staleMin = Number(r.threshold ?? 3);
  if (!hb || Date.now() - Number(hb) > staleMin * 60_000)
    await openAlert({ type: 'monitor_down', subjectType: 'system', subjectId: 'health', title: `Health monitor silent for over ${staleMin} min` }, r);
  else await resolveAlerts({ types: ['monitor_down'], subjectType: 'system', subjectId: 'health' }, 'Health monitor heartbeat restored');
}
