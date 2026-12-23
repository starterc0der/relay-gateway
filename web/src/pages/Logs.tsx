import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useApi, api, PageHead, Icon, Loading, Empty, Drawer, Select, St, Switch,
  fmtNum, fmtUsd, fmtMs, fmtTime, ERROR_LABEL, PROVIDER_NAME, downloadCsv,
} from '../lib';

const STATUS: Record<string, { tone: string; label: string }> = { success: { tone: 'ok', label: 'OK' }, failed_over: { tone: 'cool', label: 'Failed over' }, failed: { tone: 'down', label: 'Failed' } };

export function Logs() {
  const [params, setParams] = useSearchParams();
  const [f, setF] = useState({ client: '', status: '', model: '', key: params.get('key') ?? '', failovers: false, q: '' });
  const [older, setOlder] = useState<any[]>([]);
  const [tail, setTail] = useState(true);
  const qs = new URLSearchParams(Object.entries({ ...f, failovers: f.failovers ? 'true' : '' }).filter(([, v]) => v) as any).toString();
  const { data, error } = useApi(`/api/admin/logs?${qs}`, { poll: tail });
  const { data: opts } = useApi('/api/admin/filters', { poll: false });
  const nav = useNavigate();
  useEffect(() => setOlder([]), [qs]);
  const set = (k: string) => (v: any) => setF({ ...f, [k]: v });
  const rows = [...(data?.rows ?? []), ...older];
  const openId = params.get('id');
  const loadOlder = async () => { const last = rows[rows.length - 1]; if (!last) return; const r = await api(`/api/admin/logs?${qs}&before=${encodeURIComponent(last.at)}`); setOlder([...older, ...r.rows]); };

  return <>
    <PageHead title="Request Logs" sub="Every request through Relay: who called, which key served it, and how many attempts it took. Prompts and responses are not stored.">
      <button className="btn" onClick={() => downloadCsv('relay-logs', rows.map((r) => ({ time: r.at, request_id: r.request_id, client: r.client, route: r.route, model: r.model, key: r.key_label, attempts: r.attempts, status: r.status, http: r.http_status, error: r.error_class, latency_ms: r.latency_ms, tokens_in: r.tokens_in, tokens_out: r.tokens_out, cost: r.cost, equivalent: r.list_cost })))}><Icon n="download" />Export</button>
    </PageHead>
    <section className="card" style={{ overflow: 'hidden' }}>
      <div className="toolbar" style={{ flexWrap: 'wrap' }}>
        <div className="inp" style={{ width: 220 }}><Icon n="search" /><input placeholder="Request ID (req_…)" value={f.q} onChange={(e) => set('q')(e.target.value.trim())} aria-label="Search request ID" /></div>
        <div style={{ width: 170 }}><Select label="Client" value={f.client} onChange={set('client')} options={[{ v: '', l: 'All clients' }, ...(opts?.clients ?? []).map((c: any) => ({ v: c.id, l: c.name }))]} /></div>
        <div style={{ width: 140 }}><Select label="Status" value={f.status} onChange={set('status')} options={[{ v: '', l: 'All statuses' }, { v: 'success', l: 'OK' }, { v: 'failed_over', l: 'Failed over' }, { v: 'failed', l: 'Failed' }]} /></div>
        <div style={{ width: 200 }}><Select label="Model" value={f.model} onChange={set('model')} options={[{ v: '', l: 'All models' }, ...(opts?.models ?? []).map((m: string) => ({ v: m, l: m }))]} /></div>
        <div style={{ width: 140 }}><Select label="Key" value={f.key} onChange={set('key')} options={[{ v: '', l: 'All keys' }, ...(opts?.keys ?? []).map((k: any) => ({ v: k.id, l: k.label }))]} /></div>
        <button className={`chip${f.failovers ? ' on' : ''}`} onClick={() => set('failovers')(!f.failovers)}><Icon n="bolt" />Failovers only</button>
        <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }} className="t2"><Switch on={tail} onChange={setTail} label="Live tail" />Live tail</span>
      </div>
      {!data ? <Loading error={error} /> : !rows.length ? <div className="cb2"><Empty icon="logs" title="No requests match" text="Requests appear here a few seconds after they finish." /></div> :
      <div className="tw"><table className="tbl dense" style={{ minWidth: 1150 }}>
        <thead><tr><th>Time</th><th>Request ID</th><th>Client</th><th>Virtual</th><th>Provider / model</th><th>Key used</th><th className="r">Attempts</th><th>Status</th><th className="r">Latency</th><th className="r">Tokens in / out</th><th className="r">Cost</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.request_id} className={`clickable${openId === r.request_id ? ' sel' : ''}`} onClick={() => setParams({ ...Object.fromEntries(params), id: r.request_id })}>
          <td className="n t2">{fmtTime(r.at)}</td><td className="mono">{r.request_id}</td><td>{r.client ?? '—'}</td><td className="mono">{r.route ?? '—'}</td>
          <td><span className="t3">{r.provider ? PROVIDER_NAME[r.provider] ?? r.provider : ''}</span> <span className="mono t2" style={{ fontSize: 11.5 }}>{r.model ?? '—'}</span></td>
          <td className="mono">{r.key_label ?? '—'}</td>
          <td className={`r n ${r.attempts > 1 ? 'tcool' : ''}`}>{r.attempts}</td>
          <td><St tone={STATUS[r.status]?.tone ?? 'off'} sq>{r.status === 'failed' ? `${r.http_status} ${ERROR_LABEL[r.error_class]?.label ?? r.error_class ?? ''}` : STATUS[r.status]?.label}</St></td>
          <td className="r n">{fmtMs(r.latency_ms)}</td>
          <td className="r n">{fmtNum(r.tokens_in)} / {fmtNum(r.tokens_out)}{r.estimated && <span className="t3" title="Provider sent no usage; estimated"> ~</span>}</td>
          <td className="r n">{fmtUsd(r.cost, true)}{Number(r.list_cost) > Number(r.cost) && <span className="sub">{fmtUsd(r.list_cost, true)} equiv.</span>}</td>
        </tr>)}</tbody>
      </table></div>}
      <div className="tfoot"><span>Showing {rows.length} requests · {fmtNum(data?.total24h)} in the last 24h</span>{data?.rows.length === 50 && <span className="r"><button className="btn sm" onClick={loadOlder}>Older</button></span>}</div>
    </section>
    {openId && <LogDrawer id={openId} onClose={() => { const p = Object.fromEntries(params); delete p.id; setParams(p); }} nav={nav} />}
  </>;
}

function LogDrawer({ id, onClose, nav }: { id: string; onClose: () => void; nav: (to: string) => void }) {
  const { data, error } = useApi(`/api/admin/logs/${id}`, { poll: false });
  return <Drawer title={<span className="mono">{id}</span>} sub={data ? `${new Date(data.at).toISOString().replace('T', ' ').slice(0, 19)} UTC · ${data.client ?? 'unknown client'} · virtual model ${data.route}` : ''} onClose={onClose} wide>
    {!data ? <Loading error={error} /> : <>
      <St tone={STATUS[data.status]?.tone ?? 'off'} icon={data.status === 'failed' ? 'crit' : 'okCircle'}>{data.http_status} {data.status === 'failed' ? ERROR_LABEL[data.error_class]?.label ?? data.error_class : STATUS[data.status]?.label}</St>
      <div><div className="sec" style={{ marginBottom: 10 }}>Attempt timeline</div>
        {!data.attempt_log.length ? <p className="t2">No upstream attempt was made: {ERROR_LABEL[data.error_class]?.label ?? 'no healthy key was available'}.</p> :
        <div className="tl">{data.attempt_log.map((a: any, i: number) => <div className="tli" key={i} style={{ gridTemplateColumns: '70px 18px 1fr' }}>
          <span className="tm">Attempt {i + 1}</span><div className="rail2"><i style={{ background: a.status === 200 ? 'var(--ok)' : 'var(--down)' }} /><u /></div>
          <div className="tb"><div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><a href={`/keys/${a.keyId}`} onClick={(e) => { e.preventDefault(); nav(`/keys/${a.keyId}`); }} className="mono fg" style={{ fontWeight: 500 }}>{a.key}</a>
            <St tone={a.status === 200 ? 'ok' : 'down'} sq>{a.status === 200 ? '200 OK' : `${a.status || 'network'} ${ERROR_LABEL[a.cls]?.label ?? a.cls ?? ''}`}</St><span className="n t2">{fmtMs(a.ms)}</span></div>
            <span className="mono t3" style={{ fontSize: 11.5 }}>{a.model}</span>
            {a.message && <span>{a.message}</span>}
            {a.status !== 200 && i < data.attempt_log.length - 1 && <span className="t3">{a.cls === 'upstream' || a.cls === 'model' ? 'Moved to the next model in the chain.' : 'Failed over to the next key immediately.'}</span>}
          </div></div>)}</div>}
      </div>
      <dl className="kv" style={{ gridTemplateColumns: '140px 1fr' }}>
        <dt>Total latency</dt><dd className="n">{fmtMs(data.latency_ms)}</dd>
        <dt>Attempts</dt><dd className="n">{data.attempts}</dd>
        <dt>Model</dt><dd className="mono">{data.model ?? '—'}</dd>
        <dt>Streaming</dt><dd>{data.stream ? 'yes' : 'no'}</dd>
        <dt>Tokens in / out</dt><dd className="n">{fmtNum(data.tokens_in)} / {fmtNum(data.tokens_out)}{data.estimated ? ' (estimated)' : ''}</dd>
        <dt>Cost</dt><dd className="n">{fmtUsd(data.cost, true)}</dd>
        <dt>Equivalent cost</dt><dd className="n">{fmtUsd(data.list_cost, true)} <span className="t3">at paid prices</span></dd>
        <dt>Billed</dt><dd className="n">{fmtUsd(data.billed, true)}</dd>
      </dl>
      <div className="callout cool"><Icon n="lock" c="lg" /><span>Metadata only. Prompts and responses are not stored.</span></div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {[...new Map<number, any>(data.attempt_log.map((a: any) => [a.keyId, a])).values()].map((a: any) => <button key={a.keyId} className="btn sm" onClick={() => nav(`/keys/${a.keyId}`)}><Icon n="key" />Open key {a.key}</button>)}
        {data.client_id && <button className="btn sm" onClick={() => nav(`/clients/${data.client_id}`)}><Icon n="clients" />Open client</button>}
      </div>
    </>}
  </Drawer>;
}
