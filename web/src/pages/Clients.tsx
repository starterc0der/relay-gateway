import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useApi, api, useAction, useApp, rangeQuery, RANGE_LABEL, PageHead, Card, Icon, Kpi, Loading, Empty, Drawer, Field, Input, St, Secret, Bar,
  fmtNum, fmtUsd, fmtPct, ago, initials, downloadCsv,
} from '../lib';

export function Clients() {
  const app = useApp();
  const { data, error, reload } = useApi(`/api/admin/clients?${rangeQuery(app)}`);
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState('');
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);
  const nav = useNavigate();
  if (!data) return <Loading error={error} />;
  const rl = RANGE_LABEL[app.range];
  const rows = data.clients.filter((c: any) => !status || c.status === status);
  const sum = (k: string) => data.clients.reduce((s: number, c: any) => s + Number(c[k] || 0), 0);
  const active = data.clients.filter((c: any) => c.status === 'active').length;

  return <>
    <PageHead title="Clients" sub="Bot owners who call Relay with their own API key. Usage, quota and cost per client.">
      <button className="btn pri" onClick={() => setParams({ create: '1' })}><Icon n="plus" />Create client</button>
    </PageHead>
    <div className="grid4">
      <Kpi label="Active clients" icon="clients" value={`${active} / ${data.clients.length}`} foot={<span className="sub2">{data.clients.length - active ? `${data.clients.length - active} suspended` : 'none suspended'}</span>} />
      <Kpi label={`Tokens, ${rl}`} icon="hash" value={fmtNum(sum('tin') + sum('tout'))} foot={<span className="sub2">{fmtNum(sum('tin'))} in / {fmtNum(sum('tout'))} out</span>} spark={data.series.map((r: any) => r.tokens)} />
      <Kpi label={`Requests, ${rl}`} icon="pulse" value={fmtNum(sum('requests'))} foot={<span className="sub2">{fmtPct(sum('requests') ? sum('failed') / sum('requests') : null)} failed</span>} spark={data.series.map((r: any) => r.requests)} />
      <Kpi label="Billed vs cost" icon="dollar" value={fmtUsd(sum('billed'))} foot={<span className="sub2">provider cost {fmtUsd(sum('cost'))} · equivalent {fmtUsd(sum('list_cost'))}</span>} />
    </div>
    <section className="card" style={{ overflow: 'hidden' }}>
      <div className="toolbar">
        <div className="seg txt"><button className={status === '' ? 'on' : ''} onClick={() => setStatus('')}>All</button><button className={status === 'active' ? 'on' : ''} onClick={() => setStatus('active')}>Active</button><button className={status === 'suspended' ? 'on' : ''} onClick={() => setStatus('suspended')}>Suspended</button></div>
        <span style={{ marginLeft: 'auto' }}><button className="btn sm" onClick={() => downloadCsv('relay-clients', rows.map((c: any) => ({ name: c.name, email: c.contact_email, status: c.status, plan: c.plan, quota: c.monthly_token_quota, quota_used: c.quotaUsed, requests: c.requests, tokens_in: c.tin, tokens_out: c.tout, cost: c.cost, equivalent: c.list_cost, billed: c.billed })))}><Icon n="download" />Export CSV</button></span>
      </div>
      {!data.clients.length ? <div className="cb2"><Empty icon="clients" title="No clients yet" text="Create a client to issue its Relay API key."><button className="btn pri" onClick={() => setParams({ create: '1' })}><Icon n="plus" />Create client</button></Empty></div> :
      <div className="tw"><table className="tbl" style={{ minWidth: 1100 }}>
        <thead><tr><th>Client</th><th>Status</th><th className="r">Relay keys</th><th>Plan</th><th>Monthly token quota</th><th className="r">Tokens</th><th className="r">Requests</th><th className="r">Error rate</th><th>Last active</th><th className="r">Cost / equivalent</th></tr></thead>
        <tbody>{rows.map((c: any) => {
          const q = c.monthly_token_quota ? c.quotaUsed / c.monthly_token_quota : null;
          return <tr key={c.id} className="clickable" onClick={() => nav(`/clients/${c.id}`)}>
            <td><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="av" style={{ width: 28, height: 28, borderRadius: 9, fontSize: 11, flex: 'none' }}>{initials(c.name)}</span><div><span className="fg" style={{ fontWeight: 500 }}>{c.name}</span><span className="sub">{c.contact_email ?? '—'}</span></div></div></td>
            <td>{c.status === 'suspended' ? <St tone="down" icon="ban">Suspended</St> : q != null && q >= 0.8 ? <St tone="warn" icon="warn">Quota {Math.round(q * 100)}%</St> : <St tone="ok" icon="okCircle">Active</St>}</td>
            <td className="r n">{c.keys}</td>
            <td className="t2">{c.plan}</td>
            <td>{c.monthly_token_quota ? <div className="cell2"><Bar pct={(q ?? 0) * 100} tone={q! >= 0.9 ? 'd' : q! >= 0.8 ? 'w' : 'a'} /><span className="n">{fmtNum(c.quotaUsed)} / {fmtNum(c.monthly_token_quota)}</span></div> : <span className="t3">unlimited</span>}</td>
            <td className="r n">{fmtNum(c.tin + c.tout)}</td>
            <td className="r n">{fmtNum(c.requests)}</td>
            <td className={`r n ${c.requests && c.failed / c.requests > 0.05 ? 'tdown' : ''}`}>{fmtPct(c.requests ? c.failed / c.requests : null)}</td>
            <td className="t2">{ago(c.last_active)}</td>
            <td className="r n">{fmtUsd(c.cost)}<span className="sub">{fmtUsd(c.list_cost)} equiv.</span></td>
          </tr>;
        })}</tbody>
      </table></div>}
      <div className="tfoot"><span>{rows.length} clients</span></div>
    </section>
    {params.get('create') && <CreateClient onClose={() => setParams({})} onCreated={(name, key) => { setParams({}); setIssued({ name, key }); void reload(); }} />}
    {issued && <Drawer title="Client created" sub={issued.name} onClose={() => setIssued(null)} footer={<><span style={{ flex: 1 }} /><button className="btn pri" onClick={() => setIssued(null)}>Done</button></>}>
      <div className="callout warn"><Icon n="key" c="lg" /><span>This is the <b>only time</b> the key is shown. Copy it now and give it to the client.</span></div>
      <Secret value={issued.key} />
      <CurlSnippet apiKey={issued.key} />
    </Drawer>}
  </>;
}

export function CurlSnippet({ apiKey, model = 'smart' }: { apiKey: string; model?: string }) {
  const { status } = useApp();
  const base = status?.baseUrl || location.origin;
  const code = `curl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${apiKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`;
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}><span className="sec">Quickstart</span><div className="code" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{code}</div></div>;
}

function CreateClient({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, key: string) => void }) {
  const { data: f0 } = useApi('/api/admin/filters', { poll: false });
  const [f, setF] = useState({ name: '', contact_email: '', plan: 'standard', allowed_routes: [] as string[], monthly_token_quota: '', rpm_limit: '', markup_pct: '', portal_password: '' });
  const { run, busy } = useAction();
  const set = (k: string) => (v: any) => setF({ ...f, [k]: v });
  const toggle = (r: string) => set('allowed_routes')(f.allowed_routes.includes(r) ? f.allowed_routes.filter((x) => x !== r) : [...f.allowed_routes, r]);
  return <Drawer title="Create client" sub="A client is one bot owner with their own Relay API key." onClose={onClose}
    footer={<><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !f.name.trim()} onClick={async () => { const r = await run(() => api('/api/admin/clients', { body: f })); if (r) onCreated(f.name, r.key); }}>Create client</button></>}>
    <Field label="Client name"><Input value={f.name} onChange={set('name')} autoFocus placeholder="Kora Support Bot" /></Field>
    <Field label="Contact email" hint="Also the client portal sign-in."><Input value={f.contact_email} onChange={set('contact_email')} type="email" icon="mail" /></Field>
    <Field label="Allowed virtual models" hint="None selected = all models.">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{(f0?.routes ?? []).map((r: string) => <button key={r} className={`chip${f.allowed_routes.includes(r) ? ' on' : ''}`} onClick={() => toggle(r)}><span className={`cb${f.allowed_routes.includes(r) ? ' on' : ''}`}>{f.allowed_routes.includes(r) && <Icon n="check" />}</span><span className="mono">{r}</span></button>)}
        {!f0?.routes?.length && <span className="t3">No virtual models yet.</span>}</div>
    </Field>
    <div className="row" style={{ gap: 12 }}>
      <Field label="Monthly token quota" style={{ flex: 1 }}><Input mono value={f.monthly_token_quota} onChange={set('monthly_token_quota')} unit="tokens" placeholder="unlimited" /></Field>
      <Field label="Rate limit" style={{ flex: 1 }}><Input mono value={f.rpm_limit} onChange={set('rpm_limit')} unit="req/min" placeholder="none" /></Field>
    </div>
    <div className="row" style={{ gap: 12 }}>
      <Field label="Plan" style={{ flex: 1 }}><Input value={f.plan} onChange={set('plan')} /></Field>
      <Field label="Markup" style={{ flex: 1 }} hint="Blank = workspace default"><Input mono value={f.markup_pct} onChange={set('markup_pct')} unit="%" /></Field>
    </div>
    <Field label="Portal password (optional)" hint="Lets the client sign in at /portal to see usage and manage keys."><Input type="password" value={f.portal_password} onChange={set('portal_password')} autoComplete="new-password" /></Field>
    <p className="t3" style={{ fontSize: 12 }}>After you create the client, Relay shows its API key <b>once</b>. Only a short prefix is shown afterwards.</p>
  </Drawer>;
}
