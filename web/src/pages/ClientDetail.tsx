import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  useApi, api, useAction, useApp, rangeQuery, RANGE_LABEL, Card, Icon, Kpi, Loading, Empty, Modal, Field, Input, St, Secret, Delta, LineChart, Legend, BarList, Bar,
  fmtNum, fmtUsd, fmtPct, fmtDate, fmtDateTime, ago, initials, delta, ERROR_LABEL, PROVIDER_NAME,
} from '../lib';
import { CurlSnippet } from './Clients';
import { GuardrailsCard } from './Guardrails';

export function ClientDetail() {
  const { id } = useParams();
  const app = useApp();
  const { data, error, reload } = useApi(`/api/admin/clients/${id}?${rangeQuery(app)}`);
  const { data: f0 } = useApi('/api/admin/filters', { poll: false });
  const [edit, setEdit] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const { run } = useAction();
  const nav = useNavigate();
  if (!data) return <Loading error={error} />;
  const c = data.client, cur = data.cur, prev = data.prev;
  const rl = RANGE_LABEL[app.range];
  const quotaPct = c.monthly_token_quota ? data.quotaUsed / c.monthly_token_quota : null;
  const dom = new Date().getUTCDate(), dim = new Date(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0).getDate();
  const projected = quotaPct != null ? (quotaPct / dom) * dim : null;
  const billed = cur.cost * (1 + data.markup / 100);
  const issue = () => setIssuing(true);

  return <>
    <div className="ph">
      <div>
        <div className="crumb"><Link to="/clients">Clients</Link><Icon n="chevRight" c="sm" /><span>{c.name}</span></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span className="av" style={{ width: 36, height: 36, borderRadius: 11 }}>{initials(c.name)}</span>
          <h1>{c.name}</h1>
          {c.status === 'suspended' ? <St tone="down" icon="ban">Suspended</St> : <St tone="ok" icon="okCircle">Active</St>}
          <span className="tag">{c.plan} plan</span>
        </div>
        <p className="sub">{c.contact_email ?? 'no email'} · client since {fmtDate(c.created_at)} · allowed models {c.allowed_routes.length ? c.allowed_routes.map((r: string) => <span key={r} className="tag mono" style={{ marginLeft: 4 }}>{r}</span>) : 'all'}{c.portal ? ' · portal enabled' : ''}</p>
      </div>
      <div className="acts">
        <button className="btn" onClick={issue}><Icon n="key" />Issue API key</button>
        <button className="btn" onClick={() => setEdit(true)}><Icon n="edit" />Edit limits</button>
        {c.status === 'active'
          ? <button className="btn dng" onClick={async () => { if (confirm(`Suspend ${c.name}? All its requests get 403 until reactivated.`)) { await run(() => api(`/api/admin/clients/${c.id}/status`, { body: { status: 'suspended' } }), 'Client suspended'); void reload(); } }}><Icon n="ban" />Suspend client</button>
          : <button className="btn pri" onClick={async () => { await run(() => api(`/api/admin/clients/${c.id}/status`, { body: { status: 'active' } }), 'Client reactivated'); void reload(); }}><Icon n="play" />Reactivate</button>}
      </div>
    </div>

    {issuing && <IssueKeyModal c={c} model={c.allowed_routes[0] ?? f0?.routes?.[0] ?? 'smart'} onIssued={() => void reload()} onClose={() => setIssuing(false)} />}

    <div className="grid4">
      <Kpi label="Requests" icon="pulse" value={fmtNum(cur.requests)} foot={<Delta d={delta(cur.requests, prev.requests)} good="neu" label={rl} />} spark={data.series.map((r: any) => r.requests)} />
      <Kpi label="Tokens in / out" icon="hash" value={fmtNum(cur.tin)} small={`/ ${fmtNum(cur.tout)}`} foot={<Delta d={delta(cur.tin + cur.tout, prev.tokens)} good="neu" label={rl} />} spark={data.series.map((r: any) => r.tin + r.tout)} />
      <Kpi label="Error rate" icon="warn" value={cur.requests ? ((cur.failed / cur.requests) * 100).toFixed(1) : '—'} small={cur.requests ? '%' : undefined} foot={<span className="sub2">{fmtNum(cur.failed)} failed requests</span>} spark={data.series.map((r: any) => (r.requests ? r.failed / r.requests : 0))} color="var(--down)" />
      <Kpi label="Cost / billed" icon="dollar" value={fmtUsd(cur.cost)} foot={<span className="sub2">billed {fmtUsd(billed)} · {data.markup}% markup · equivalent {fmtUsd(cur.list_cost)}</span>} spark={data.series.map((r: any) => r.cost)} />
    </div>

    <div className="row">
      <div className="c8"><Card title="Usage over time" sub={rl}>
        {cur.requests ? <><LineChart rows={data.series} label="Tokens in and out" series={[{ key: 'tin', color: 'var(--p1)', label: 'Tokens in' }, { key: 'tout', color: 'var(--p3)', label: 'Tokens out' }]} />
          <Legend items={[{ color: 'var(--p1)', label: 'Tokens in' }, { color: 'var(--p3)', label: 'Tokens out' }]} /></> : <Empty icon="usage" title="No traffic in this range" />}
      </Card></div>
      <div className="c4" style={{ flex: '1 1 340px' }}><Card title="Monthly quota">
        {c.monthly_token_quota ? <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div className="n fg" style={{ fontSize: 22, fontWeight: 600 }}>{fmtNum(data.quotaUsed)} <span className="t3" style={{ fontSize: 14 }}>of {fmtNum(c.monthly_token_quota)} tokens · {Math.round(quotaPct! * 100)}%</span></div>
          <Bar pct={quotaPct! * 100} tone={quotaPct! >= 0.9 ? 'd' : quotaPct! >= 0.8 ? 'w' : 'a'} />
          <span className="t2">Resets on the 1st (UTC). Projected {Math.round(projected! * 100)}% by month end at the current pace. Alert at 80%; requests get quota_exceeded at 100%.</span>
        </div> : <span className="t3">No token quota. Set one with Edit limits.</span>}
        <div className="hr" style={{ margin: '14px 0' }} />
        <dl className="kv" style={{ gridTemplateColumns: '110px 1fr' }}><dt>Rate limit</dt><dd className="n">{c.rpm_limit ? `${c.rpm_limit} req/min` : 'none'}</dd><dt>Markup</dt><dd className="n">{data.markup}%{c.markup_pct == null ? ' (default)' : ''}</dd></dl>
      </Card></div>
    </div>

    <div className="row">
      <div className="c4"><Card title="Models used" sub="share of requests">
        {data.models.length ? <BarList fmt={(n) => fmtPct(n / Math.max(1, cur.requests), 0)} cols="1fr 70px 44px" items={data.models.map((m: any) => ({ name: <span className="mono" style={{ fontSize: 12 }}>{m.model}</span>, value: m.n, tone: 'n' }))} /> : <Empty icon="usage" title="No usage" />}
      </Card></div>
      <div className="c4"><Card title="Which provider keys served this client" sub="traces cost back to a key" body={false}>
        {data.keysServed.length ? <table className="tbl dense"><thead><tr><th>Key</th><th>Provider</th><th className="r">Requests</th><th className="r">Share</th></tr></thead>
          <tbody>{data.keysServed.map((k: any) => <tr key={k.key_id} className="clickable" onClick={() => nav(`/keys/${k.key_id}`)}><td className="mono">{k.label}</td><td>{PROVIDER_NAME[k.provider] ?? k.provider}</td><td className="r n">{fmtNum(k.n)}</td><td className="r n">{fmtPct(k.n / Math.max(1, cur.requests), 0)}</td></tr>)}</tbody></table>
          : <div className="cb2"><Empty icon="key" title="No requests yet" /></div>}
      </Card></div>
      <div className="c4"><Card title="Errors" sub={rl}>
        {data.errors.length ? <BarList cols="150px 1fr 44px" items={data.errors.map((e: any) => ({ name: ERROR_LABEL[e.cls]?.label ?? e.cls, value: e.n, tone: 'd' }))} /> : <Empty icon="okCircle" title="No failed requests" />}
      </Card></div>
    </div>

    <GuardrailsCard key={JSON.stringify(c.guardrails)} title="Guardrails" sub="your rules for this client; always apply" value={c.guardrails}
      onSave={async (g) => { await api(`/api/admin/clients/${c.id}`, { method: 'PATCH', body: { guardrails: g } }); void reload(); }}
      note={<OwnRules g={c.portal_guardrails} portal={c.portal} />} />

    <Card title="Relay API keys" sub="shown once, then masked" body={false} right={<button className="btn sm pri" onClick={issue}><Icon n="plus" />Issue API key</button>}>
      <table className="tbl"><thead><tr><th>Label</th><th>Key</th><th>Created</th><th>Last used</th><th>Status</th><th /></tr></thead>
        <tbody>{data.keys.map((k: any) => <tr key={k.id}><td className="fg">{k.name}</td><td className="mono t2">{k.prefix}</td><td className="t2">{fmtDate(k.created_at)}</td><td className="t2">{ago(k.last_used_at)}</td>
          <td>{k.status === 'active' ? <St tone="ok">Active</St> : <St tone="off">Revoked</St>}</td>
          <td className="r">{k.status === 'active' && <button className="btn sm dng" onClick={async () => { if (confirm(`Revoke ${k.name}? Requests with it fail immediately.`)) { await run(() => api(`/api/admin/clients/${c.id}/keys/${k.id}`, { method: 'DELETE' }), 'Key revoked'); void reload(); } }}>Revoke</button>}</td></tr>)}</tbody></table>
    </Card>

    <Card title="Activity log">
      {data.activity.length ? <div className="tl">{data.activity.map((a: any, i: number) => <div className="tli" key={i}><span className="tm">{fmtDateTime(a.at)}</span><div className="rail2"><i style={{ background: 'var(--tx3)' }} /><u /></div><div className="tb"><b>{a.action}</b><span>{a.actor}</span></div></div>)}</div> : <Empty icon="clock" title="No activity yet" />}
    </Card>

    {edit && <EditClient c={c} routes={f0?.routes ?? []} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} onDeleted={() => nav('/clients')} />}
  </>;
}

// What the client added in the portal, read-only here: their rules add to yours and can't remove them.
function OwnRules({ g, portal }: { g: any; portal: boolean }) {
  const parts = [g?.system_prompt && 'a system prompt', g?.blocked?.length && `${g.blocked.length} blocked phrase${g.blocked.length > 1 ? 's' : ''}`, g?.pii && 'personal data hidden', g?.check_output && 'answers checked'].filter(Boolean);
  return <div className="callout"><Icon n="info" /><span>{parts.length ? <>The client also set {parts.join(', ')} in the portal{g.blocked?.length ? <>: <span className="mono">{g.blocked.join(', ')}</span></> : ''}.</> : portal ? 'The client has not added rules of their own in the portal.' : 'Enable the portal (Edit limits) to let the client add rules of their own.'}</span></div>;
}

function IssueKeyModal({ c, model, onIssued, onClose }: { c: any; model: string; onIssued: () => void; onClose: () => void }) {
  const [name, setName] = useState('prod');
  const [key, setKey] = useState<string | null>(null);
  const { run, busy } = useAction();
  const submit = async () => {
    if (!name.trim() || busy) return;
    const r = await run(() => api(`/api/admin/clients/${c.id}/keys`, { body: { name: name.trim() } }));
    if (r) { setKey(r.key); onIssued(); }
  };
  if (key) return <Modal title="New key issued" icon="key" onClose={onClose} footer={<button className="btn pri" onClick={onClose}>I copied it</button>}>
    <p>This is the only time the key <b>{name.trim()}</b> for {c.name} is shown. Copy it now.</p>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}><Secret value={key} /><CurlSnippet apiKey={key} model={model} /></div>
  </Modal>;
  return <Modal title={`Issue API key for ${c.name}`} icon="key" onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !name.trim()} onClick={submit}><Icon n="plus" />Issue key</button></>}>
    <p>Creates another Relay key for this client. It shares the client's limits and allowed models. Older keys keep working until you revoke them.</p>
    <div style={{ marginTop: 12 }}><Field label="Label" hint="Only for you, e.g. prod, staging, laptop"><Input value={name} onChange={setName} maxLength={40} autoFocus aria-label="Key label" onKeyDown={(e) => e.key === 'Enter' && submit()} /></Field></div>
  </Modal>;
}

function EditClient({ c, routes, onClose, onSaved, onDeleted }: { c: any; routes: string[]; onClose: () => void; onSaved: () => void; onDeleted: () => void }) {
  const [f, setF] = useState({ name: c.name, contact_email: c.contact_email ?? '', plan: c.plan, allowed_routes: c.allowed_routes as string[], monthly_token_quota: c.monthly_token_quota ?? '', rpm_limit: c.rpm_limit ?? '', markup_pct: c.markup_pct ?? '', portal_password: '' });
  const { run, busy } = useAction();
  const set = (k: string) => (v: any) => setF({ ...f, [k]: v });
  return <Modal title={`Edit ${c.name}`} icon="edit" onClose={onClose}
    footer={<><button className="btn dng" style={{ marginRight: 'auto' }} onClick={async () => { if (confirm(`Delete ${c.name} and all its keys? Usage history stays until retention removes it.`) && await run(() => api(`/api/admin/clients/${c.id}`, { method: 'DELETE' }), 'Client deleted')) onDeleted(); }}>Delete client</button>
      <button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={async () => { if (await run(() => api(`/api/admin/clients/${c.id}`, { method: 'PATCH', body: { ...f, portal_password: f.portal_password || undefined } }), 'Client updated')) onSaved(); }}>Save</button></>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
      <div className="row" style={{ gap: 12 }}><Field label="Name" style={{ flex: 1 }}><Input value={f.name} onChange={set('name')} /></Field><Field label="Plan" style={{ flex: 1 }}><Input value={f.plan} onChange={set('plan')} /></Field></div>
      <Field label="Contact email"><Input value={f.contact_email} onChange={set('contact_email')} /></Field>
      <Field label="Allowed virtual models" hint="None selected = all"><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{routes.map((r) => <button key={r} className={`chip${f.allowed_routes.includes(r) ? ' on' : ''}`} onClick={() => set('allowed_routes')(f.allowed_routes.includes(r) ? f.allowed_routes.filter((x) => x !== r) : [...f.allowed_routes, r])}><span className="mono">{r}</span></button>)}</div></Field>
      <div className="row" style={{ gap: 12 }}><Field label="Token quota / month" style={{ flex: 1 }}><Input mono value={f.monthly_token_quota} onChange={set('monthly_token_quota')} /></Field><Field label="Rate limit (req/min)" style={{ flex: 1 }}><Input mono value={f.rpm_limit} onChange={set('rpm_limit')} /></Field></div>
      <div className="row" style={{ gap: 12 }}><Field label="Markup %" style={{ flex: 1 }}><Input mono value={f.markup_pct} onChange={set('markup_pct')} /></Field><Field label={c.portal ? 'New portal password' : 'Portal password'} style={{ flex: 1 }} hint={c.portal ? 'Leave blank to keep' : 'Enables the client portal'}><Input type="password" value={f.portal_password} onChange={set('portal_password')} autoComplete="new-password" /></Field></div>
    </div>
  </Modal>;
}
