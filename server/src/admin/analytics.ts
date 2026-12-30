import type { FastifyInstance } from 'fastify';
import { q, q1, redis, getSettings, setSettings, audit } from '../core.ts';
import { getStates } from '../keystate.ts';
import { checkKey } from '../worker/health.ts';
import { providers, probeModelFor } from '../providers/index.ts';
import { keySnapshot } from './keys.ts';
import { parseRange, fill, BIN, bad, notFound } from './util.ts';

// shortcut: analytics query raw usage_events (no rollup tables); fine up to a few million rows, add hourly rollups when 30d views get slow
const KPI_SQL = `count(*)::int requests,
  count(*) filter (where status <> 'failed')::int ok,
  count(*) filter (where status = 'failed_over')::int failovers,
  coalesce(sum(tokens_in),0)::bigint tin, coalesce(sum(tokens_out),0)::bigint tout,
  coalesce(sum(cost),0) cost, coalesce(sum(list_cost),0) list_cost,
  percentile_cont(0.5) within group (order by latency_ms) filter (where status <> 'failed') p50,
  percentile_cont(0.95) within group (order by latency_ms) filter (where status <> 'failed') p95,
  percentile_cont(0.99) within group (order by latency_ms) filter (where status <> 'failed') p99`;

/** Optional filters shared by Usage and Logs. Returns SQL and params, starting at $offset. */
function filters(qs: any, offset: number) {
  const parts: string[] = [], params: unknown[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); parts.push(sql.replaceAll('?', `$${offset + params.length}`)); };
  if (qs.client) add('u.client_id = ?', Number(qs.client));
  if (qs.key) add(`(u.key_id = ? or u.attempt_log @> jsonb_build_array(jsonb_build_object('keyId', ?::int)))`, Number(qs.key));
  if (qs.model) add('u.model = ?', qs.model);
  if (qs.route) add('u.route = ?', qs.route);
  if (qs.provider) add('u.provider = ?', qs.provider);
  if (qs.status) add('u.status = ?', qs.status);
  if (qs.failovers === 'true') parts.push('u.attempts > 1');
  return { sql: parts.length ? ' and ' + parts.join(' and ') : '', params };
}

export function registerAnalytics(r: FastifyInstance) {
  // Sidebar + top bar
  r.get('/api/admin/status', async () => {
    const [states, alerts, s, keys] = await Promise.all([
      getStates(),
      q1(`select count(*) filter (where status='open' and (snoozed_until is null or snoozed_until < now()))::int open,
            count(*) filter (where status='open' and severity='critical' and (snoozed_until is null or snoozed_until < now()))::int critical from alerts`),
      getSettings(),
      q('select id, provider from provider_keys'),
    ]);
    const list = keys.map((k) => states.get(k.id)?.s ?? 'healthy');
    return {
      workspace: s.workspace_name, paused: s.traffic_paused, baseUrl: s.public_base_url,
      pool: { total: list.length, healthy: list.filter((x) => x === 'healthy').length, down: list.filter((x) => x === 'removed').length, providers: new Set(keys.map((k) => k.provider)).size },
      alerts,
      monitorAlive: Date.now() - (Number(await redis.get('hb:health')) || 0) < 120_000,
    };
  });

  r.get('/api/admin/overview', async (req) => {
    const rg = parseRange(req.query);
    const [cur, prev, spark, throughput, top, mix, errors, alerts, alertCounts] = await Promise.all([
      q1(`select ${KPI_SQL} from usage_events where at >= $1 and at < $2`, [rg.from, rg.to]),
      q1(`select ${KPI_SQL} from usage_events where at >= $1 and at < $2`, [rg.prevFrom, rg.from]),
      q(`select ${BIN(rg.bucket)} t, ${KPI_SQL} from usage_events where at >= $1 and at < $2 group by 1 order by 1`, [rg.from, rg.to]),
      q(`select date_bin('1 minute', at, timestamptz '1970-01-01') t, count(*) filter (where status='success')::int success,
           count(*) filter (where status='failed_over')::int failed_over, count(*) filter (where status='failed')::int failed,
           percentile_cont(0.95) within group (order by latency_ms) filter (where status <> 'failed') p95
         from usage_events where at > now() - interval '60 minutes' group by 1 order by 1`),
      q(`select c.id, c.name, sum(u.tokens_in + u.tokens_out)::bigint tokens from usage_events u join clients c on c.id=u.client_id
         where u.at >= $1 and u.at < $2 group by 1,2 order by 3 desc limit 8`, [rg.from, rg.to]),
      q(`select provider, model, sum(tokens_in + tokens_out)::bigint tokens, count(*)::int n, sum(cost) cost, sum(list_cost) list_cost
         from usage_events where at >= $1 and at < $2 and model is not null group by 1,2 order by 3 desc`, [rg.from, rg.to]),
      q(`select a->>'cls' cls, count(*)::int n from usage_events u, jsonb_array_elements(u.attempt_log) a
         where u.at >= $1 and u.at < $2 and a->>'cls' is not null group by 1 order by 2 desc`, [rg.from, rg.to]),
      q(`select id, type, severity, title, status, subject_type, subject_id, opened_at, acked_by, resolved_at from alerts order by opened_at desc limit 5`),
      q(`select severity, count(*)::int n from alerts where status='open' and (snoozed_until is null or snoozed_until < now()) group by 1`),
    ]);
    const live60 = fill(throughput, { ...rg, from: new Date(Date.now() - 59 * 60e3), to: new Date(), bucketMs: 60e3, bucket: '1 minute' }, { success: 0, failed_over: 0, failed: 0, p95: null } as any);
    const p95Live = await q1(`select percentile_cont(0.95) within group (order by latency_ms) p95 from usage_events where at > now() - interval '5 minutes' and status <> 'failed'`);
    return {
      range: rg, cur, prev,
      spark: fill(spark, rg, { requests: 0, ok: 0, failovers: 0, tin: 0, tout: 0, cost: 0, list_cost: 0, p50: null, p95: null, p99: null } as any),
      throughput: live60, liveP95: p95Live?.p95 ?? null,
      topClients: top, mix, errors, alerts, alertCounts,
      keys: await keySnapshot(),
    };
  });

  // ---------- Usage & Analytics ----------
  r.get('/api/admin/usage', async (req) => {
    const qs = req.query as any;
    const rg = parseRange(qs);
    const f = filters(qs, 2);
    const s = await getSettings();
    // Subquery exposes plain column names so KPI_SQL applies unchanged.
    const markup = Number(s.default_markup_pct) || 0;
    const base = `from (select u.*, c.name client_name, c.plan, u.cost * (1 + coalesce(c.markup_pct, ${markup}) / 100) billed_cost,
        (select label from provider_keys k where k.id = u.key_id) key_label
      from usage_events u left join clients c on c.id = u.client_id where u.at >= $1 and u.at < $2${f.sql}) x`;
    const p = [rg.from, rg.to, ...f.params];
    const group = ({ client: 'client_name', key: 'key_label', provider: 'provider', model: 'model', route: 'route' } as Record<string, string>)[qs.group] ?? 'client_name';
    const billed = 'coalesce(sum(billed_cost),0) billed';
    const [series, totals, breakdown, byPlan] = await Promise.all([
      q(`select ${BIN(rg.bucket)} t, ${KPI_SQL}, count(*) filter (where status='failed')::int failed, ${billed} ${base} group by 1 order by 1`, p),
      q1(`select ${KPI_SQL}, ${billed} ${base}`, p),
      q(`select coalesce(${group}, '—') name, ${KPI_SQL}, ${billed} ${base} group by 1 order by requests desc limit 200`, p),
      q(`select coalesce(plan, '—') plan, coalesce(sum(cost),0) cost, ${billed} ${base} group by 1 order by 2 desc`, p),
    ]);
    return { range: rg, series: fill(series, rg, { requests: 0, ok: 0, failovers: 0, tin: 0, tout: 0, cost: 0, list_cost: 0, p50: null, p95: null, p99: null, failed: 0, billed: 0 } as any), totals, breakdown, byPlan };
  });

  r.get('/api/admin/filters', async () => ({
    clients: await q('select id, name from clients order by name'),
    keys: await q('select id, label from provider_keys order by label'),
    models: (await q(`select distinct model from usage_events where model is not null and at > now() - interval '30 days' order by 1`)).map((x) => x.model),
    routes: (await q('select name from routes order by name')).map((x) => x.name),
    providers: (await q('select distinct provider from provider_keys order by 1')).map((x) => x.provider),
  }));

  // ---------- Request logs ----------
  r.get('/api/admin/logs', async (req) => {
    const qs = req.query as any;
    const f = filters(qs, 0);
    const p: unknown[] = [...f.params];
    let extra = '';
    if (qs.q) { p.push(qs.q); extra += ` and u.request_id like $${p.length} || '%'`; }
    if (qs.before) { p.push(qs.before); extra += ` and u.at < $${p.length}`; }
    if (qs.since) { p.push(qs.since); extra += ` and u.at > $${p.length}`; }
    const limit = Math.min(Number(qs.limit) || 50, 200);
    const rows = await q(`select u.request_id, u.at, u.client_id, c.name client, u.route, u.provider, u.model, u.key_id, k.label key_label, u.attempts, u.status,
        u.http_status, u.error_class, u.latency_ms, u.tokens_in, u.tokens_out, u.cost, u.list_cost, u.stream, u.estimated
      from usage_events u left join clients c on c.id=u.client_id left join provider_keys k on k.id=u.key_id
      where true${f.sql}${extra} order by u.at desc limit ${limit}`, p);
    const total = await q1(`select count(*)::int n from usage_events u where u.at > now() - interval '24 hours'`);
    return { rows, total24h: total.n };
  });

  r.get('/api/admin/logs/:id', async (req) => {
    const s = await getSettings();
    const row = await q1(`select u.*, c.name client, c.markup_pct, k.label key_label from usage_events u left join clients c on c.id=u.client_id
      left join provider_keys k on k.id=u.key_id where u.request_id=$1`, [(req.params as any).id]);
    if (!row) throw notFound('Request not found');
    return { ...row, billed: row.cost * (1 + (row.markup_pct ?? s.default_markup_pct) / 100) };
  });

  // ---------- Health monitor ----------
  r.get('/api/admin/health', async () => {
    const [keys, probes, last, s] = await Promise.all([
      keySnapshot(),
      q(`select key_id, extract(epoch from date_bin('1 minute', at, timestamptz '1970-01-01'))::bigint * 1000 t, bool_and(ok) ok, max(kind) kind
         from probe_results where at > now() - interval '60 minutes' group by 1, 2 order by 2`),
      q(`select distinct on (key_id) key_id, at, ok, status, detail, latency_ms, kind from probe_results order by key_id, at desc`),
      getSettings(),
    ]);
    const p50 = await q(`select key_id, percentile_cont(0.5) within group (order by latency_ms) p50, count(*)::int n, count(*) filter (where ok)::int ok
      from probe_results where at > now() - interval '60 minutes' group by 1`);
    const lastBy = new Map(last.map((x) => [x.key_id, x])), pBy = new Map(p50.map((x) => [x.key_id, x]));
    return {
      keys: keys.map((k) => ({ ...k, grid: probes.filter((p) => p.key_id === k.id).map((p) => ({ t: p.t, ok: p.ok, kind: p.kind })), last: lastBy.get(k.id) ?? null, probeP50: pBy.get(k.id)?.p50 ?? null, passed: pBy.get(k.id)?.ok ?? 0, probes: pBy.get(k.id)?.n ?? 0 })),
      probeProviders: Object.values(providers).map((a) => ({ id: a.id, name: a.name, model: s.probe_models?.[a.id] ?? '', default: probeModelFor(a.id, { probe_model: s.probe_model }) })),
      settings: { probe_interval_s: s.probe_interval_s, probe_model: s.probe_model, failure_threshold: s.failure_threshold, failure_window_s: s.failure_window_s, cooldown_base_s: s.cooldown_base_s, cooldown_max_s: s.cooldown_max_s },
      monitorAlive: Date.now() - (Number(await redis.get('hb:health')) || 0) < 120_000,
    };
  });

  r.patch('/api/admin/health/settings', async (req) => {
    const b = req.body as any;
    const n = (k: string, min: number, max: number) => { if (b[k] === undefined) return; const v = Number(b[k]); if (!(v >= min && v <= max)) throw bad(`${k} must be ${min}-${max}`); return v; };
    const patch: Record<string, unknown> = {
      probe_interval_s: n('probe_interval_s', 15, 3600), failure_threshold: n('failure_threshold', 1, 50), failure_window_s: n('failure_window_s', 10, 3600),
      cooldown_base_s: n('cooldown_base_s', 5, 3600), cooldown_max_s: n('cooldown_max_s', 30, 86400),
    };
    if (b.probe_model !== undefined) patch.probe_model = String(b.probe_model).trim();
    if (b.probe_models !== undefined) {
      if (typeof b.probe_models !== 'object' || b.probe_models === null || Array.isArray(b.probe_models)) throw bad('probe_models must be an object');
      const out: Record<string, string> = {};
      for (const [id, v] of Object.entries(b.probe_models)) {
        if (!providers[id]) throw bad(`Unknown provider ${id}`);
        const m = String(v ?? '').trim();
        if (!m) continue; // empty = provider default
        // a typo here would make every probe fail, so the model must be in that provider's catalog
        if (!(await q1('select 1 from model_prices where provider=$1 and model=$2', [id, m]))) throw bad(`${m} is not in the ${providers[id].name} model catalog`);
        out[id] = m;
      }
      patch.probe_models = out;
    }
    await setSettings(Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
    await audit(req.admin!.email, 'Changed probe settings', 'health');
    return { ok: true };
  });

  r.post('/api/admin/health/run', async () => {
    const [keys, states, s] = await Promise.all([q('select * from provider_keys'), getStates(), getSettings()]);
    const todo = keys.filter((k) => !['paused', 'removed', 'probing'].includes(states.get(k.id)?.s ?? 'healthy'));
    const res = await Promise.all(todo.map((k) => checkKey(k, states.get(k.id), s).then((x) => ({ id: k.id, ok: x.ok })).catch(() => ({ id: k.id, ok: false }))));
    return { checked: res.length, passed: res.filter((x) => x.ok).length };
  });

  // ---------- search (command palette) ----------
  r.get('/api/admin/search', async (req) => {
    const term = String((req.query as any).q ?? '').trim();
    if (!term) return { keys: [], clients: [], requests: [] };
    const [keys, clients, requests] = await Promise.all([
      q(`select id, label, provider from provider_keys where label ilike '%' || $1 || '%' order by label limit 5`, [term]),
      q(`select id, name from clients where name ilike '%' || $1 || '%' or contact_email ilike '%' || $1 || '%' order by name limit 5`, [term]),
      q(`select request_id, at, status from usage_events where request_id like $1 || '%' order by at desc limit 5`, [term]),
    ]);
    return { keys, clients, requests };
  });
}
