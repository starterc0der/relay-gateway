import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useApi, api, useAction, PageHead, Card, Icon, Loading, Empty, St, Field, Input, Select, Switch, Drawer,
  fmtDateTime, fmtTime, ago, SEV,
} from '../lib';

const METRICS = [{ v: 'error_rate', l: 'Error rate (%)', unit: '%' }, { v: 'failover_rate', l: 'Failover rate (%)', unit: '%' }, { v: 'latency_p95', l: 'p95 latency (ms)', unit: 'ms' }, { v: 'requests', l: 'Request count', unit: 'req' }];
const STATUS_TONE: Record<string, [string, string, string]> = { open: ['down', 'crit', 'Open'], acknowledged: ['warn', 'check', 'Acknowledged'], resolved: ['ok', 'okCircle', 'Resolved'] };

export function Alerts() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'rules' ? 'rules' : 'alerts';
  const { data: counts } = useApi('/api/admin/alerts?status=open');
  const { data: rules } = useApi<any[]>('/api/admin/alert-rules', { poll: false });
  return <>
    <PageHead title="Alerts & Incidents" sub={tab === 'alerts' ? 'Everything that needs an operator: severity, state and a suggested next step. Alerts live here only; nothing is sent to external channels.' : 'Rules decide what becomes an alert.'}>
      <button className="btn pri" onClick={() => setParams({ tab: 'rules', create: '1' })}><Icon n="plus" />Create rule</button>
    </PageHead>
    <div className="tabs">
      <a className={`tab${tab === 'alerts' ? ' on' : ''}`} href="#" onClick={(e) => { e.preventDefault(); setParams({}); }}>Alerts<span className="cnt">{counts?.counts.open ?? 0}</span></a>
      <a className={`tab${tab === 'rules' ? ' on' : ''}`} href="#" onClick={(e) => { e.preventDefault(); setParams({ tab: 'rules' }); }}>Alert rules<span className="cnt">{rules?.length ?? 0}</span></a>
    </div>
    {tab === 'alerts' ? <AlertFeed /> : <Rules />}
  </>;
}

function AlertFeed() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState('open');
  const [severity, setSeverity] = useState('');
  const { data, error, reload } = useApi(`/api/admin/alerts?status=${status}${severity ? `&severity=${severity}` : ''}`);
  const selId = params.get('id');
  useEffect(() => { if (data?.rows.length && !selId) setParams({ id: String(data.rows[0].id) }, { replace: true }); }, [data, selId, setParams]);
  if (!data) return <Loading error={error} />;
  return <div className="row" style={{ alignItems: 'flex-start' }}>
    <div style={{ flex: '1 1 520px', minWidth: 0 }}>
      <section className="card" style={{ overflow: 'hidden' }}>
        <div className="toolbar" style={{ flexWrap: 'wrap' }}>
          {[['open', 'Open', data.counts.open], ['acknowledged', 'Acknowledged', data.counts.acknowledged], ['snoozed', 'Snoozed', data.counts.snoozed], ['resolved', 'Resolved (7d)', data.counts.resolved]].map(([v, l, n]) =>
            <button key={v} className={`chip${status === v ? ' on' : ''}`} onClick={() => setStatus(v as string)}>{l} <b>{n}</b></button>)}
          <span className="sep" />
          <div style={{ width: 150 }}><Select label="Severity" value={severity} onChange={setSeverity} options={[{ v: '', l: 'All severities' }, { v: 'critical', l: 'Critical' }, { v: 'warning', l: 'Warning' }, { v: 'info', l: 'Info' }]} /></div>
        </div>
        {!data.rows.length ? <div className="cb2"><Empty icon="okCircle" title={status === 'open' ? 'Nothing needs you right now' : 'No alerts here'} /></div> :
          <div>{data.rows.map((a: any) => {
            const s = SEV[a.severity]; const st = STATUS_TONE[a.status];
            return <div key={a.id} className={`al clickable${String(a.id) === selId ? ' sel' : ''}`} style={{ padding: '12px 18px' }} onClick={() => setParams({ id: String(a.id) })}>
              <span className={`ai ${s.cls}`}><Icon n={s.icon} /></span>
              <div className="am"><b style={{ whiteSpace: 'normal' }}>{a.title}</b><span>{a.type.replace(/_/g, ' ')} · {fmtDateTime(a.opened_at)}{a.snoozed_until && new Date(a.snoozed_until) > new Date() ? ` · snoozed until ${fmtTime(a.snoozed_until)}` : ''}</span></div>
              <St tone={st[0]} icon={st[1]}>{st[2]}</St>
            </div>;
          })}</div>}
      </section>
    </div>
    <div style={{ flex: '1.1 1 560px', minWidth: 0 }}>{selId ? <AlertDetail id={selId} onChange={reload} /> : <Card><Empty icon="bell" title="Select an alert" /></Card>}</div>
  </div>;
}

function AlertDetail({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, error, reload } = useApi(`/api/admin/alerts/${id}`, { poll: false });
  const { run, busy } = useAction();
  const nav = useNavigate();
  if (!data) return <Card><Loading error={error} /></Card>;
  const a = data.alert, ctx = data.ctx, s = SEV[a.severity], st = STATUS_TONE[a.status];
  const act = async (action: string, msg: string, body = {}) => { await run(() => api(`/api/admin/alerts/${a.id}/${action}`, { body }), msg); void reload(); onChange(); };
  return <section className="card">
    <div className="ch">
      <span className={`ai ${s.cls}`} style={{ width: 28, height: 28, borderRadius: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', background: `var(--${a.severity === 'critical' ? 'down' : a.severity === 'warning' ? 'warn' : 'cool'}-bg)`, color: `var(--${a.severity === 'critical' ? 'down' : a.severity === 'warning' ? 'warn' : 'cool'})` }}><Icon n={s.icon} c="lg" /></span>
      <div style={{ minWidth: 0 }}><div className="ct" style={{ fontSize: 15, whiteSpace: 'normal' }}>{a.title}</div><div className="cs">{s.label} · {a.type.replace(/_/g, ' ')} · opened {fmtDateTime(a.opened_at)} · {ago(a.opened_at)}</div></div>
      <div className="r"><St tone={st[0]} icon={st[1]}>{st[2]}</St></div>
    </div>
    <div className="cb2" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {a.detail && <div><div className="sec" style={{ marginBottom: 6 }}>What happened</div><p className="t2">{a.detail}</p></div>}
      <dl className="kv" style={{ gridTemplateColumns: '130px 1fr' }}>
        {ctx.key && <><dt>Key</dt><dd className="mono">{ctx.key.label} · …{ctx.key.last4} · {ctx.key.tier}</dd><dt>Affected routes</dt><dd className="mono">{ctx.routes?.join(', ') || 'none'}</dd></>}
        {ctx.client && <><dt>Client</dt><dd>{ctx.client.name}</dd></>}
        {ctx.route && <><dt>Route</dt><dd className="mono">{ctx.route}</dd></>}
        <dt>Pool capacity</dt><dd className="n">{ctx.pool.healthy} of {ctx.pool.total} live{ctx.pool.total ? ` (${Math.round((ctx.pool.healthy / ctx.pool.total) * 100)}%)` : ''}</dd>
        {a.acked_by && <><dt>Acknowledged</dt><dd>{a.acked_by} · {fmtDateTime(a.acked_at)}</dd></>}
        {a.resolved_at && <><dt>Resolved</dt><dd>{a.resolved_by} · {fmtDateTime(a.resolved_at)}</dd></>}
      </dl>
      {a.action && <div className="callout cool"><Icon n="info" c="lg" /><div><b>Suggested action</b><div className="t2">{a.action}</div></div></div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {a.status === 'open' && <button className="btn pri" disabled={busy} onClick={() => act('ack', 'Acknowledged')}><Icon n="check" />Acknowledge</button>}
        {a.status === 'acknowledged' && <button className="btn" disabled={busy} onClick={() => act('reopen', 'Reopened')}><Icon n="undo" />Reopen</button>}
        {a.status !== 'resolved' && <button className="btn" disabled={busy} onClick={() => act('snooze', 'Snoozed for 1 hour', { minutes: 60 })}><Icon n="clock" />Snooze 1h</button>}
        {a.status !== 'resolved' && <button className="btn" disabled={busy} onClick={() => act('resolve', 'Resolved')}><Icon n="okCircle" />Resolve</button>}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          {ctx.key && <button className="btn" onClick={() => nav(`/keys/${ctx.key.id}`)}><Icon n="key" />Open key</button>}
          {ctx.key && a.type === 'key_revoked' && <button className="btn" onClick={() => nav(`/keys/${ctx.key.id}?rotate=1`)}><Icon n="refresh" />Rotate key</button>}
          {ctx.client && <button className="btn" onClick={() => nav(`/clients/${ctx.client.id}`)}><Icon n="clients" />Open client</button>}
          {ctx.route && <button className="btn" onClick={() => nav('/routing')}><Icon n="routing" />Open routing</button>}
        </span>
      </div>
      <div className="hr" />
      <div><div className="sec" style={{ marginBottom: 12 }}>Timeline</div>
        <div className="tl">{[...a.timeline].reverse().map((t: any, i: number) => <div className="tli" key={i}><span className="tm">{fmtDateTime(t.at)}</span><div className="rail2"><i style={{ background: i === a.timeline.length - 1 ? `var(--${a.severity === 'critical' ? 'down' : 'warn'})` : 'var(--tx3)' }} /><u /></div><div className="tb"><b>{t.text}</b></div></div>)}</div>
      </div>
    </div>
  </section>;
}

function Rules() {
  const { data, error, reload } = useApi<any[]>('/api/admin/alert-rules', { poll: false });
  const { data: opts } = useApi('/api/admin/filters', { poll: false });
  const [params, setParams] = useSearchParams();
  const [edit, setEdit] = useState<any>(null);
  const { run } = useAction();
  if (!data) return <Loading error={error} />;
  const cond = (r: any) => {
    if (r.type === 'metric') return [METRICS.find((m) => m.v === r.metric)?.l ?? r.metric, `${r.op === 'lt' ? '<' : '>'} ${r.threshold}`, `${r.window_min} min`];
    const map: Record<string, [string, string, string]> = {
      key_revoked: ['Provider returns 401 / 403', '—', 'immediately'], key_no_credits: ['Provider returns 402', '—', 'immediately'], key_exhausted: ['Free daily request cap hit', '—', 'immediately'],
      key_rate_limited: ['Key enters cooldown', `≥ ${r.threshold}×`, `${r.window_min} min`], model_disabled: ['Model 404 on a key', '—', 'immediately'], route_exhausted: ['Every key in a chain failed', '≥ 1 request', 'immediately'],
      pool_capacity: ['Live keys / total keys', `< ${r.threshold}%`, 'continuous'], error_rate: ['Failed requests', `> ${r.threshold}%`, `${r.window_min} min`], latency_p95: ['p95 latency', `> ${r.threshold} ms`, `${r.window_min} min`],
      key_budget: ['Key spend vs monthly cap', `≥ ${r.threshold}%`, 'month'], client_quota: ['Client token quota used', `≥ ${r.threshold}%`, 'month'], monitor_down: ['Health worker heartbeat missing', `> ${r.threshold} min`, 'continuous'],
    };
    return map[r.type] ?? [r.type, '', ''];
  };
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
    <Card title="Rules" sub={`${data.length} rules, built-in defaults plus yours`} body={false}>
      <div className="tw"><table className="tbl" style={{ minWidth: 820 }}>
        <thead><tr><th style={{ width: '24%' }}>Rule</th><th>Condition</th><th>Threshold</th><th>Window</th><th>Severity</th><th className="r">On</th><th /></tr></thead>
        <tbody>{data.map((r) => { const [c, t, w] = cond(r); const s = SEV[r.severity]; return <tr key={r.id}>
          <td className="fg" style={{ fontWeight: 500 }}>{r.name}{r.type === 'metric' && r.scope !== 'all' && <span className="sub mono">{r.scope}</span>}</td>
          <td className="t2">{c}</td><td className="mono">{t}</td><td className="n t2">{w}</td>
          <td><St tone={r.severity === 'critical' ? 'down' : r.severity === 'warning' ? 'warn' : 'off'} icon={s.icon}>{s.label}</St></td>
          <td className="r"><Switch on={r.enabled} label={`Enable ${r.name}`} onChange={async (v) => { await run(() => api(`/api/admin/alert-rules/${r.id}`, { method: 'PATCH', body: { enabled: v } }), v ? 'Rule enabled' : 'Rule disabled'); void reload(); }} /></td>
          <td className="r">{(r.threshold != null || r.type === 'metric') && <button className="ibtn s" aria-label="Edit rule" onClick={() => setEdit(r)}><Icon n="edit" /></button>}
            {!r.builtin && <button className="ibtn s" aria-label="Delete rule" onClick={async () => { if (confirm(`Delete rule ${r.name}?`)) { await run(() => api(`/api/admin/alert-rules/${r.id}`, { method: 'DELETE' }), 'Rule deleted'); void reload(); } }}><Icon n="trash" /></button>}</td>
        </tr>; })}</tbody></table></div>
    </Card>
    {params.get('create') && <NewRule opts={opts} onClose={() => setParams({ tab: 'rules' })} onSaved={() => { setParams({ tab: 'rules' }); void reload(); }} />}
    {edit && <EditRule r={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); void reload(); }} />}
  </div>;
}

function EditRule({ r, onClose, onSaved }: { r: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: r.name, threshold: String(r.threshold ?? ''), window_min: String(r.window_min), severity: r.severity });
  const { run, busy } = useAction();
  return <Drawer title={`Edit rule: ${r.name}`} onClose={onClose} footer={<><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={async () => { if (await run(() => api(`/api/admin/alert-rules/${r.id}`, { method: 'PATCH', body: { name: f.name, threshold: f.threshold === '' ? null : Number(f.threshold), window_min: Number(f.window_min), severity: f.severity } }), 'Rule saved')) onSaved(); }}>Save rule</button></>}>
    <Field label="Name"><Input value={f.name} onChange={(v) => setF({ ...f, name: v })} /></Field>
    <div className="row" style={{ gap: 12 }}>
      <Field label="Threshold" style={{ flex: 1 }}><Input mono value={f.threshold} onChange={(v) => setF({ ...f, threshold: v })} /></Field>
      <Field label="Window" style={{ flex: 1 }}><Input mono value={f.window_min} onChange={(v) => setF({ ...f, window_min: v })} unit="min" /></Field>
    </div>
    <SeverityPick value={f.severity} onChange={(v) => setF({ ...f, severity: v })} />
  </Drawer>;
}

function SeverityPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <Field label="Severity"><div style={{ display: 'flex', gap: 8 }}>{['info', 'warning', 'critical'].map((s) => <button key={s} className={`chip${value === s ? ' on' : ''}`} onClick={() => onChange(s)}><Icon n={SEV[s].icon} c="sm" />{SEV[s].label}</button>)}</div></Field>;
}

function NewRule({ opts, onClose, onSaved }: { opts: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: '', metric: 'latency_p95', scope: 'all', op: 'gt', threshold: '3000', window_min: '5', severity: 'warning' });
  const [now, setNow] = useState<any>(null);
  const { run, busy } = useAction();
  const set = (k: string) => (v: string) => setF({ ...f, [k]: v });
  useEffect(() => { const t = setTimeout(() => api('/api/admin/alert-rules/preview', { body: { metric: f.metric, scope: f.scope, window_min: Number(f.window_min) || 5 } }).then(setNow).catch(() => setNow(null)), 300); return () => clearTimeout(t); }, [f.metric, f.scope, f.window_min]);
  const unit = METRICS.find((m) => m.v === f.metric)?.unit;
  const scopes = [{ v: 'all', l: 'Whole gateway' }, ...(opts?.routes ?? []).map((r: string) => ({ v: `route:${r}`, l: `Virtual model: ${r}` })), ...(opts?.models ?? []).map((m: string) => ({ v: `model:${m}`, l: `Model: ${m}` })), ...(opts?.clients ?? []).map((c: any) => ({ v: `client:${c.id}`, l: `Client: ${c.name}` })), ...(opts?.keys ?? []).map((k: any) => ({ v: `key:${k.id}`, l: `Key: ${k.label}` }))];
  const firing = now?.value != null && (f.op === 'gt' ? now.value > Number(f.threshold) : now.value < Number(f.threshold));
  return <Drawer title="New rule" sub="condition, threshold, duration, severity" onClose={onClose}
    footer={<><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !f.name} onClick={async () => { if (await run(() => api('/api/admin/alert-rules', { body: { ...f, threshold: Number(f.threshold), window_min: Number(f.window_min) } }), 'Rule created')) onSaved(); }}>Save rule</button></>}>
    <Field label="Name"><Input value={f.name} onChange={set('name')} placeholder="Slow free models" autoFocus /></Field>
    <Field label="Condition"><Select label="Metric" value={f.metric} onChange={set('metric')} options={METRICS.map((m) => ({ v: m.v, l: m.l }))} /></Field>
    <Field label="Scope"><Select label="Scope" value={f.scope} onChange={set('scope')} options={scopes} /></Field>
    <div className="row" style={{ gap: 12 }}>
      <Field label="Operator" style={{ flex: 1 }}><Select label="Operator" value={f.op} onChange={set('op')} options={[{ v: 'gt', l: 'greater than' }, { v: 'lt', l: 'less than' }]} /></Field>
      <Field label="Threshold" style={{ flex: 1 }}><Input mono value={f.threshold} onChange={set('threshold')} unit={unit} /></Field>
      <Field label="Over the last" style={{ flex: 1 }}><Input mono value={f.window_min} onChange={set('window_min')} unit="min" /></Field>
    </div>
    <SeverityPick value={f.severity} onChange={set('severity')} />
    <div className="callout cool"><Icon n="info" c="lg" /><span>Alert when <b>{METRICS.find((m) => m.v === f.metric)?.l}</b> {f.scope !== 'all' && <>for <b className="mono">{f.scope}</b> </>}is {f.op === 'gt' ? 'above' : 'below'} <b className="n">{f.threshold}{unit}</b> over <b className="n">{f.window_min} min</b>. Rate rules need at least 10 requests in the window.
      {now && <> Right now: <b className="n">{now.value == null ? 'no data' : `${Math.round(now.value * 10) / 10}${unit}`}</b> from {now.n} requests{firing ? ', so it would fire.' : '.'}</>}</span></div>
  </Drawer>;
}
