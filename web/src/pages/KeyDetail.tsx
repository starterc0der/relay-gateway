import { useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import {
  useApi, api, useAction, Icon, Card, KeyState, stateView, Loading, Modal, Field, Input, Seg, BarList, LineChart, Empty, St,
  fmtPct, fmtMs, fmtNum, fmtUsd, fmtTime, fmtDate, fmtDateTime, ago, countdown, useTick, ERROR_LABEL, PROVIDER_COLOR, PROVIDER_NAME,
} from '../lib';
import { DeleteKeyModal } from './Keys';

const TONE: Record<string, string> = { healthy: 'ok', cooling: 'cool', probing: 'warn', exhausted: 'warn', removed: 'down', paused: 'off' };

export function KeyDetail() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/api/admin/keys/${id}`);
  const [params, setParams] = useSearchParams();
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);
  const { run } = useAction();
  const nav = useNavigate();
  useTick(1000);
  if (!data) return <Loading error={error} />;
  const k = data.key, l = data.live ?? { state: k.status };
  const v = stateView(l.state, l.reason);
  const act = async (a: string, msg: string) => { await run(() => api(`/api/admin/keys/${k.id}/${a}`, { body: {} }), msg); void reload(); };
  const last = data.events[0];

  return <>
    <div className="ph">
      <div>
        <div className="crumb"><Link to="/keys">Provider Keys</Link><Icon n="chevRight" c="sm" /><span>{k.label}</span></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h1 className="mono" style={{ fontSize: 22 }}>{k.label}</h1>
          <span className="pv"><i className="pd" style={{ background: PROVIDER_COLOR(k.provider) }} />{PROVIDER_NAME[k.provider] ?? k.provider}</span>
          <KeyState state={l.state} reason={l.reason} />
          <span className="pv t2"><i className={`dot ${v.circuitTone}`} style={{ width: 7, height: 7 }} />Circuit {v.circuit}</span>
        </div>
        <p className="sub">…{k.last4} · {k.tier} tier · created {fmtDate(k.created_at)}{k.meta?.rotatedAt ? ` · last rotated ${ago(k.meta.rotatedAt)}` : ''}{k.tags.length ? ' · tags ' : ''}{k.tags.map((t: string) => <span key={t} className="tag" style={{ marginLeft: 4 }}>{t}</span>)}</p>
      </div>
      <div className="acts">
        <button className="btn" onClick={() => act('test', 'Check finished')}><Icon n="flask" />Test now</button>
        {l.state === 'paused' ? <button className="btn" onClick={() => act('resume', 'Key resumed')}><Icon n="play" />Resume</button> : <button className="btn" onClick={() => act('pause', 'Key paused')}><Icon n="pause" />Pause</button>}
        <button className={`btn${['removed', 'cooling', 'exhausted'].includes(l.state) ? '' : ' dis'}`} disabled={!['removed', 'cooling', 'exhausted'].includes(l.state)} onClick={() => act('restore', 'Restore requested: the key is probed before it rejoins the pool')}><Icon n="undo" />Restore to pool</button>
        <button className="btn" onClick={() => setParams({ rotate: '1' })}><Icon n="refresh" />Rotate key</button>
        <button className="btn dng" onClick={() => setDel(true)}><Icon n="trash" />Delete</button>
      </div>
    </div>

    {l.state !== 'healthy' && <StateCallout l={l} />}
    {k.disabled_models.length > 0 && <div className="callout warn"><Icon n="ban" c="lg" /><div style={{ flex: 1 }}><b>Models disabled on this key</b> <span className="t2">The provider said these models are not available to this key (404). Relay skips them for this key only.</span>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>{k.disabled_models.map((m: string) => <span key={m} className="chip"><span className="mono">{m}</span><button className="linkbtn" onClick={async () => { await run(() => api(`/api/admin/keys/${k.id}`, { method: 'PATCH', body: { enableModel: m } }), `Re-enabled ${m}`); void reload(); }}>Re-enable</button></span>)}</div></div></div>}

    <Card title="Health, last 24 hours">
      <div className="grid4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 20 }}>
        {[
          ['Checks passed', data.probes.n ? fmtPct(data.probes.ok / data.probes.n) : '—', `${data.probes.ok} of ${data.probes.n} checks and probes`],
          ['Rate-limit incidents', String(data.incidents), 'entered cooldown'],
          ['Removals', String(data.removals), 'from the live pool'],
          ['Last state change', last ? fmtTime(last.at) : '—', last ? `${stateView(last.from_state ?? 'healthy').label} to ${stateView(last.to_state, last.reason).label}` : 'none yet'],
          k.tier === 'free' ? (l.freeLimit == null ? ['Free requests today', String(l.freeUsed ?? 0), 'no daily cap · provider rate limits apply'] : ['Free requests today', `${l.freeUsed ?? 0} / ${l.freeLimit}`, 'resets 00:00 UTC · shared per account']) : ['Spend this month', fmtUsd(data.month.cost), k.monthly_budget ? `of ${fmtUsd(k.monthly_budget)} cap` : 'no cap set'],
          ['Equivalent value this month', fmtUsd(data.month.list_cost), 'at paid model prices'],
        ].map(([a, b, c]) => <div key={a}><div className="t3" style={{ fontSize: 12 }}>{a}</div><div className="n fg" style={{ fontSize: 24, fontWeight: 600, marginTop: 2 }}>{b}</div><div className="t3" style={{ fontSize: 11.5 }}>{c}</div></div>)}
      </div>
    </Card>

    <div className="row">
      <div className="c6">
        <Card title="State-change history" sub="audit trail">
          {!data.events.length ? <Empty icon="clock" title="No state changes yet" /> : <div className="tl">{data.events.slice(0, 12).map((e: any, i: number) => (
            <div className="tli" key={i}><span className="tm">{fmtDateTime(e.at)}</span><div className="rail2"><i style={{ background: `var(--${TONE[e.to_state] ?? 'off'})` }} /><u /></div>
              <div className="tb"><b>{e.from_state ? stateView(e.from_state).label : 'New'} to {stateView(e.to_state, e.reason).label}</b><span>{(e.reason ?? '').replace(/_/g, ' ')}</span></div></div>
          ))}</div>}
        </Card>
      </div>
      <div className="c6" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Card title="Error breakdown" sub="attempts on this key, 24h">
          {data.errors.length ? <BarList cols="150px 1fr 56px" items={data.errors.map((e: any) => ({ name: <span style={{ display: 'flex', gap: 7, alignItems: 'center', color: 'var(--tx2)' }}><Icon n={ERROR_LABEL[e.cls]?.icon ?? 'info'} />{ERROR_LABEL[e.cls]?.label ?? e.cls}</span>, value: e.n, tone: 'n' }))} /> : <Empty icon="okCircle" title="No errors in 24h" />}
        </Card>
        <Card title="Settings" right={<button className="btn sm" onClick={() => setEdit(true)}><Icon n="edit" />Edit</button>}>
          <dl className="kv" style={{ gridTemplateColumns: '150px 1fr' }}>
            <dt>Tier</dt><dd>{k.tier === 'free' ? 'Free: used only for :free models' : 'Paid: any model'}</dd>
            <dt>Priority</dt><dd className="n">P{k.priority}</dd>
            <dt>Weight</dt><dd className="n">{k.weight}</dd>
            <dt>Monthly spend cap</dt><dd className="n">{k.monthly_budget ? `${fmtUsd(k.monthly_budget)} · ${fmtUsd(data.month.cost)} used` : 'none'}</dd>
            <dt>Used by routes</dt><dd className="mono">{data.routes.map((r: any) => (r.position ? `${r.name} (fallback ${r.position})` : r.name)).join(', ') || 'none'}</dd>
            <dt>Last check</dt><dd>{l.lastCheckAt ? `${ago(l.lastCheckAt)} · ${fmtMs(l.lastCheckMs)}` : 'pending'}</dd>
          </dl>
        </Card>
      </div>
    </div>

    <div className="row">
      {[['Requests per hour', 'requests', 'var(--tx2)'], ['Tokens per hour', 'tokens', 'var(--p1)'], ['Failed attempts per hour', 'errors', 'var(--down)']].map(([t, key, color]) => (
        <div className="c4" key={key}><Card title={t} sub="24h">{data.series.length ? <LineChart width={380} rows={data.series} height={180} label={t} series={[{ key, color, label: t }]} /> : <Empty icon="usage" title="No traffic" />}</Card></div>
      ))}
    </div>

    <Card title="Recent requests" sub="requests where this key was tried" body={false} right={<button className="btn sm ghost" onClick={() => nav(`/logs?key=${k.id}`)}><Icon n="logs" />Open in logs</button>}>
      {!data.recent.length ? <div className="cb2"><Empty icon="logs" title="No requests yet" /></div> :
      <div className="tw"><table className="tbl dense"><thead><tr><th>Time</th><th>Request ID</th><th>Client</th><th>Model</th><th className="r">Attempts</th><th>Status</th><th className="r">Latency</th><th className="r">Tokens in/out</th></tr></thead>
        <tbody>{data.recent.map((r: any) => <tr key={r.request_id} className="clickable" onClick={() => nav(`/logs?id=${r.request_id}`)}>
          <td className="n t2">{fmtTime(r.at)}</td><td className="mono">{r.request_id}</td><td>{r.client ?? '—'}</td><td className="mono t2">{r.model ?? '—'}</td><td className="r n">{r.attempts}</td>
          <td>{r.key_id === k.id ? <St tone={r.status === 'failed' ? 'down' : 'ok'} sq>{r.status === 'failed' ? `${r.http_status}` : 'served'}</St> : <St tone="cool" sq>failed over</St>}</td>
          <td className="r n">{fmtMs(r.latency_ms)}</td><td className="r n">{fmtNum(r.tokens_in)} / {fmtNum(r.tokens_out)}</td>
        </tr>)}</tbody></table></div>}
    </Card>

    {edit && <EditKeyModal k={k} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); void reload(); }} />}
    {params.get('rotate') && <RotateModal k={k} onClose={() => setParams({})} onSaved={() => { setParams({}); void reload(); }} />}
    {del && <DeleteKeyModal k={{ ...k, live: l }} onClose={() => setDel(false)} onDeleted={() => nav('/keys')} />}
  </>;
}

function StateCallout({ l }: { l: any }) {
  const tone = TONE[l.state];
  const text: Record<string, [string, string]> = {
    cooling: [`${l.reason === 'rate_limited' ? 'Rate-limited' : 'Cooling down'} since ${fmtTime(l.since)}.`, `Relay is skipping this key. Backoff step ${(l.step ?? 0) + 1}; when the timer ends the health monitor sends one tiny probe and restores it if it passes.`],
    probing: ['Probing now.', 'One 1-token request is checking whether the key works again.'],
    exhausted: ['Free daily limit reached.', 'OpenRouter allows a fixed number of free-model requests per account per UTC day. The key comes back automatically after the reset.'],
    removed: [l.reason === 'no_credits' ? 'Out of credits. Removed from the live pool.' : 'Invalid or revoked. Removed from the live pool.', 'Removed keys are never retried automatically. Fix the key (or rotate it), then use Restore to pool.'],
    paused: ['Paused by an operator.', 'Probes are off and the key receives no traffic until resumed.'],
  };
  const [b, t] = text[l.state] ?? ['', ''];
  const total = l.until && l.since ? l.until - l.since : 0;
  return <div className={`callout ${tone}`}><Icon n={stateView(l.state, l.reason).icon} c="lg" /><div style={{ flex: 1 }}><b>{b}</b> <span className="t2">{t}</span>
    {l.until && <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 10 }}>
      <span className="n fg" style={{ fontWeight: 600 }}>{l.state === 'exhausted' ? `Back at ${new Date(l.until).toISOString().slice(11, 16)} UTC` : `Retry in ${countdown(l.until)}`}</span>
      {total > 0 && <div className="bar c" style={{ flex: 1, maxWidth: 360 }}><i style={{ width: `${Math.min(100, ((Date.now() - l.since) / total) * 100)}%` }} /></div>}
    </div>}</div></div>;
}

function EditKeyModal({ k, onClose, onSaved }: { k: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ label: k.label, tier: k.tier, priority: String(k.priority), weight: String(k.weight), monthly_budget: k.monthly_budget ?? '', tags: k.tags.join(' ') });
  const { run, busy } = useAction();
  const set = (x: string) => (v: any) => setF({ ...f, [x]: v });
  return <Modal title={`Edit ${k.label}`} icon="edit" onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={async () => { if (await run(() => api(`/api/admin/keys/${k.id}`, { method: 'PATCH', body: { ...f, priority: Number(f.priority), weight: Number(f.weight), monthly_budget: f.monthly_budget === '' ? null : Number(f.monthly_budget), tags: f.tags.split(/[,\s]+/).filter(Boolean) } }), 'Key updated')) onSaved(); }}>Save</button></>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
      <Field label="Label"><Input mono value={f.label} onChange={set('label')} /></Field>
      <Field label="Tier"><Seg label="Tier" value={f.tier} onChange={set('tier')} options={[{ v: 'free', l: 'Free' }, { v: 'paid', l: 'Paid' }]} /></Field>
      <div className="row" style={{ gap: 12 }}><Field label="Priority" style={{ flex: 1 }}><Input mono value={f.priority} onChange={set('priority')} /></Field><Field label="Weight" style={{ flex: 1 }}><Input mono value={f.weight} onChange={set('weight')} /></Field></div>
      <Field label="Monthly spend cap"><Input mono value={f.monthly_budget} onChange={set('monthly_budget')} unit="$" /></Field>
      <Field label="Tags"><Input value={f.tags} onChange={set('tags')} /></Field>
    </div>
  </Modal>;
}

function RotateModal({ k, onClose, onSaved }: { k: any; onClose: () => void; onSaved: () => void }) {
  const [secret, setSecret] = useState('');
  const { run, busy } = useAction();
  return <Modal title={`Rotate ${k.label}`} icon="refresh" onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || secret.length < 8} onClick={async () => { if (await run(() => api(`/api/admin/keys/${k.id}/rotate`, { body: { secret } }), 'Key rotated. It is probed before rejoining the pool.')) onSaved(); }}>Rotate</button></>}>
    <p>Paste the new secret from the provider. The old one is discarded. The key is probed once before it rejoins the live pool.</p>
    <div style={{ marginTop: 12 }}><Field label="New API key"><div className="inp mono"><Icon n="key" /><input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value.trim())} aria-label="New API key" autoFocus /></div></Field></div>
  </Modal>;
}
