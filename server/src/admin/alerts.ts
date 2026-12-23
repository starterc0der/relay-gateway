import type { FastifyInstance } from 'fastify';
import { q, q1, audit } from '../core.ts';
import { metricValue } from '../worker/alerts.ts';
import { getStates } from '../keystate.ts';
import { bad, notFound } from './util.ts';

const append = (text: string) => `timeline = timeline || jsonb_build_array(jsonb_build_object('at', now(), 'text', ${text}::text))`;
const METRICS = ['error_rate', 'failover_rate', 'latency_p95', 'requests'];

export function registerAlerts(r: FastifyInstance) {
  r.get('/api/admin/alerts', async (req) => {
    const { status = 'open', severity, type } = req.query as any;
    const p: unknown[] = [status];
    let where = status === 'snoozed' ? `status='open' and snoozed_until > now()` : status === 'open' ? `status='open' and (snoozed_until is null or snoozed_until < now())` : 'status = $1';
    if (status === 'snoozed' || status === 'open') p.pop();
    if (severity) { p.push(severity); where += ` and severity = $${p.length}`; }
    if (type) { p.push(type); where += ` and type = $${p.length}`; }
    const rows = await q(`select * from alerts where ${where} order by case severity when 'critical' then 0 when 'warning' then 1 else 2 end, opened_at desc limit 200`, p);
    const counts = await q1(`select count(*) filter (where status='open' and (snoozed_until is null or snoozed_until < now()))::int open,
      count(*) filter (where status='open' and snoozed_until > now())::int snoozed,
      count(*) filter (where status='acknowledged')::int acknowledged,
      count(*) filter (where status='resolved' and resolved_at > now() - interval '7 days')::int resolved from alerts`);
    return { rows, counts };
  });

  r.get('/api/admin/alerts/:id', async (req) => {
    const a = await q1('select * from alerts where id=$1', [Number((req.params as any).id)]);
    if (!a) throw notFound('Alert not found');
    const ctx: any = {};
    if (a.subject_type === 'key') {
      const keyId = Number(String(a.subject_id).split(':')[0]);
      const k = await q1('select id, label, provider, tier, last4, tags from provider_keys where id=$1', [keyId]);
      if (k) {
        ctx.key = k;
        ctx.routes = (await q(`select distinct r.name, t.position from route_targets t join routes r on r.id=t.route_id where t.provider=$1 and (t.key_tier='any' or t.key_tier=$2) and (t.key_tag is null or t.key_tag = any($3))`, [k.provider, k.tier, k.tags]))
          .map((x) => (x.position ? `${x.name} (fallback ${x.position})` : x.name));
      }
    }
    if (a.subject_type === 'client') ctx.client = await q1('select id, name from clients where id=$1', [Number(a.subject_id)]);
    if (a.subject_type === 'route') ctx.route = a.subject_id;
    const states = [...(await getStates()).values()];
    const total = states.filter((s) => s.s !== 'paused').length;
    ctx.pool = { healthy: states.filter((s) => s.s === 'healthy').length, total };
    return { alert: a, ctx };
  });

  r.post('/api/admin/alerts/:id/:action', async (req) => {
    const { id, action } = req.params as any;
    const who = req.admin!.email;
    const a = await q1('select * from alerts where id=$1', [Number(id)]);
    if (!a) throw notFound('Alert not found');
    if (action === 'ack') await q(`update alerts set status='acknowledged', acked_at=now(), acked_by=$2, ${append('$3')} where id=$1 and status='open'`, [a.id, who, `Acknowledged by ${who}`]);
    else if (action === 'snooze') {
      const mins = Math.min(Math.max(Number((req.body as any)?.minutes) || 60, 5), 7 * 1440);
      await q(`update alerts set snoozed_until = now() + make_interval(mins => $2), ${append('$3')} where id=$1`, [a.id, mins, `Snoozed for ${mins} min by ${who}`]);
    } else if (action === 'resolve') await q(`update alerts set status='resolved', resolved_at=now(), resolved_by=$2, ${append('$3')} where id=$1 and status <> 'resolved'`, [a.id, who, `Resolved by ${who}`]);
    else if (action === 'reopen') await q(`update alerts set status='open', acked_at=null, acked_by=null, snoozed_until=null, ${append('$2')} where id=$1 and status='acknowledged'`, [a.id, `Reopened by ${who}`]);
    else throw bad('Unknown action');
    await audit(who, `Alert ${action}`, a.title.slice(0, 80));
    return { ok: true };
  });

  // ---------- rules ----------
  r.get('/api/admin/alert-rules', async () => q('select * from alert_rules order by builtin desc, id'));

  r.post('/api/admin/alert-rules/preview', async (req) => {
    const { metric, scope = 'all', window_min = 5 } = req.body as any;
    if (!METRICS.includes(metric)) throw bad('Unknown metric');
    return metricValue(metric, scope, Number(window_min));
  });

  r.post('/api/admin/alert-rules', async (req) => {
    const b = req.body as any;
    if (!b.name?.trim()) throw bad('Name is required');
    if (!METRICS.includes(b.metric)) throw bad('Unknown metric');
    if (!(Number(b.threshold) >= 0)) throw bad('Threshold must be a number');
    if (!/^(all|client:\d+|key:\d+|model:.+|route:.+)$/.test(b.scope ?? 'all')) throw bad('Invalid scope');
    const rule = await q1(`insert into alert_rules(type,name,severity,metric,scope,op,threshold,window_min) values('metric',$1,$2,$3,$4,$5,$6,$7) returning *`,
      [b.name.trim(), ['info', 'warning', 'critical'].includes(b.severity) ? b.severity : 'warning', b.metric, b.scope ?? 'all', b.op === 'lt' ? 'lt' : 'gt', Number(b.threshold), Math.max(1, Number(b.window_min) || 5)]);
    await audit(req.admin!.email, 'Created alert rule', rule.name);
    return rule;
  });

  r.patch('/api/admin/alert-rules/:id', async (req) => {
    const id = Number((req.params as any).id);
    const b = req.body as any;
    const rule = await q1('select * from alert_rules where id=$1', [id]);
    if (!rule) throw notFound('Rule not found');
    await q('update alert_rules set enabled=$2, threshold=$3, window_min=$4, severity=$5, name=$6 where id=$1',
      [id, b.enabled ?? rule.enabled, b.threshold ?? rule.threshold, b.window_min ?? rule.window_min, b.severity ?? rule.severity, b.name ?? rule.name]);
    if (b.enabled === false) await q(`update alerts set status='resolved', resolved_at=now(), resolved_by='rule disabled' where rule_id=$1 and status <> 'resolved'`, [id]);
    await audit(req.admin!.email, b.enabled === undefined ? 'Edited alert rule' : b.enabled ? 'Enabled alert rule' : 'Disabled alert rule', rule.name);
    return { ok: true };
  });

  r.delete('/api/admin/alert-rules/:id', async (req) => {
    const rule = await q1('delete from alert_rules where id=$1 and not builtin returning name', [Number((req.params as any).id)]);
    if (!rule) throw bad('Built-in rules can be disabled but not deleted');
    await audit(req.admin!.email, 'Deleted alert rule', rule.name);
    return { ok: true };
  });
}
