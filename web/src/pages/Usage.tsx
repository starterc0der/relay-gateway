import { useState } from 'react';
import {
  useApi, useApp, rangeQuery, RANGE_LABEL, PageHead, Card, Icon, Loading, Empty, LineChart, StackChart, Legend, Select, Seg,
  fmtNum, fmtUsd, fmtMs, fmtPct, downloadCsv,
} from '../lib';

export function Usage() {
  const app = useApp();
  const [f, setF] = useState({ client: '', key: '', model: '', route: '', status: '' });
  const [group, setGroup] = useState<'client' | 'key' | 'model' | 'route'>('client');
  const qs = new URLSearchParams({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), group }).toString();
  const { data, error } = useApi(`/api/admin/usage?${rangeQuery(app)}&${qs}`);
  const { data: opts } = useApi('/api/admin/filters', { poll: false });
  const set = (k: string) => (v: string) => setF({ ...f, [k]: v });
  const rl = RANGE_LABEL[app.range];

  const filters = <div className="toolbar" style={{ flexWrap: 'wrap', borderRadius: 14, border: '1px solid var(--line)' }}>
    <div style={{ width: 180 }}><Select label="Client" value={f.client} onChange={set('client')} options={[{ v: '', l: 'All clients' }, ...(opts?.clients ?? []).map((c: any) => ({ v: c.id, l: c.name }))]} /></div>
    <div style={{ width: 160 }}><Select label="Key" value={f.key} onChange={set('key')} options={[{ v: '', l: 'All keys' }, ...(opts?.keys ?? []).map((k: any) => ({ v: k.id, l: k.label }))]} /></div>
    <div style={{ width: 220 }}><Select label="Model" value={f.model} onChange={set('model')} options={[{ v: '', l: 'All models' }, ...(opts?.models ?? []).map((m: string) => ({ v: m, l: m }))]} /></div>
    <div style={{ width: 150 }}><Select label="Virtual model" value={f.route} onChange={set('route')} options={[{ v: '', l: 'All routes' }, ...(opts?.routes ?? []).map((r: string) => ({ v: r, l: r }))]} /></div>
    <div style={{ width: 150 }}><Select label="Status" value={f.status} onChange={set('status')} options={[{ v: '', l: 'All statuses' }, { v: 'success', l: 'Success' }, { v: 'failed_over', l: 'Failed over' }, { v: 'failed', l: 'Failed' }]} /></div>
  </div>;

  if (!data) return <><PageHead title="Usage & Analytics" />{filters}<Loading error={error} /></>;
  const t = data.totals, s = data.series;
  const series = s.map((r: any) => ({ ...r, err: r.requests ? (r.failed / r.requests) * 100 : 0 }));

  return <>
    <PageHead title="Usage & Analytics" sub={`Tokens, requests, latency, errors and cost across the gateway. ${rl[0].toUpperCase() + rl.slice(1)}.`}>
      <button className="btn" onClick={() => downloadCsv('relay-usage', data.breakdown.map((b: any) => ({ [group]: b.name, requests: b.requests, tokens_in: b.tin, tokens_out: b.tout, success: b.requests ? b.ok / b.requests : null, p95_ms: b.p95, cost: b.cost, equivalent_cost: b.list_cost, billed: b.billed })))}><Icon n="download" />Export CSV</button>
    </PageHead>
    {filters}
    {!t.requests ? <Card><Empty icon="usage" title="No requests match" text="Change the filters or the time range." /></Card> : <>
      <div className="row">
        <div className="c6"><Card title="Tokens over time" sub={`per ${data.range.bucket}`}><LineChart width={560} rows={s} label="Tokens in and out" series={[{ key: 'tin', color: 'var(--p1)', label: 'Tokens in' }, { key: 'tout', color: 'var(--p3)', label: 'Tokens out' }]} /><Legend items={[{ color: 'var(--p1)', label: `Tokens in · ${fmtNum(t.tin)}` }, { color: 'var(--p3)', label: `Tokens out · ${fmtNum(t.tout)}` }]} /></Card></div>
        <div className="c6"><Card title="Requests over time" sub={`per ${data.range.bucket}`}><StackChart width={560} height={220} rows={s.map((r: any) => ({ ...r, success: r.requests - r.failovers - r.failed }))} label="Requests" series={[{ key: 'success', color: 'var(--ok)', label: 'Success' }, { key: 'failovers', color: 'var(--fo)', label: 'Failed over' }, { key: 'failed', color: 'var(--down)', label: 'Failed' }]} /><Legend items={[{ color: 'var(--ok)', label: 'Success' }, { color: 'var(--fo)', label: 'Failed over' }, { color: 'var(--down)', label: 'Failed' }]} /></Card></div>
      </div>
      <div className="row">
        <div className="c6"><Card title="Cost over time" sub="provider cost, billed, and equivalent value of free models"><LineChart width={560} rows={s} fmt={(n) => fmtUsd(n, n < 1)} label="Cost" area={false} series={[{ key: 'list_cost', color: 'var(--fo)', label: 'Equivalent (paid prices)', dashed: true }, { key: 'billed', color: 'var(--p4)', label: 'Billed' }, { key: 'cost', color: 'var(--tx2)', label: 'Provider cost' }]} />
          <Legend items={[{ color: 'var(--tx2)', label: `Provider cost · ${fmtUsd(t.cost)}` }, { color: 'var(--p4)', label: `Billed · ${fmtUsd(t.billed)}` }, { color: 'var(--fo)', label: `Equivalent · ${fmtUsd(t.list_cost)}` }]} /></Card></div>
        <div className="c6"><Card title="Latency percentiles" sub="successful requests"><LineChart width={560} rows={s} fmt={(n) => fmtMs(n)} label="Latency" area={false} series={[{ key: 'p50', color: 'var(--ok)', label: 'p50' }, { key: 'p95', color: 'var(--warn)', label: 'p95' }, { key: 'p99', color: 'var(--down)', label: 'p99', dashed: true }]} />
          <Legend items={[{ color: 'var(--ok)', label: `p50 · ${fmtMs(t.p50)}` }, { color: 'var(--warn)', label: `p95 · ${fmtMs(t.p95)}` }, { color: 'var(--down)', label: `p99 (dashed) · ${fmtMs(t.p99)}` }]} /></Card></div>
      </div>
      <div className="row">
        <div className="c6"><Card title="Error rate over time" sub="percent of requests that failed"><LineChart width={560} rows={series} fmt={(n) => n.toFixed(1) + '%'} label="Error rate" series={[{ key: 'err', color: 'var(--down)', label: 'Failed %' }]} /></Card></div>
        <div className="c6"><Card title="Cost vs billed" sub="by client plan">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 12, marginBottom: 16 }}>
            {[['Provider cost', fmtUsd(t.cost)], ['Billed to clients', fmtUsd(t.billed)], ['Margin', fmtUsd(t.billed - t.cost)], ['Free models value', fmtUsd(t.list_cost - t.cost)]].map(([a, b]) => <div key={a}><div className="t3" style={{ fontSize: 11.5 }}>{a}</div><div className="n fg" style={{ fontSize: 18, fontWeight: 600 }}>{b}</div></div>)}
          </div>
          <div className="blist">{data.byPlan.map((p: any) => { const max = Math.max(...data.byPlan.map((x: any) => x.billed), 0.000001); return <div className="bl" key={p.plan} style={{ gridTemplateColumns: '100px 1fr 150px' }}><span className="nm">{p.plan}</span><div className="stack" style={{ height: 10 }}><i style={{ width: `${(p.cost / max) * 100}%`, background: 'var(--tx2)' }} /><i style={{ width: `${((p.billed - p.cost) / max) * 100}%`, background: 'var(--p4)' }} /></div><span className="vl">{fmtUsd(p.cost)} / {fmtUsd(p.billed)}</span></div>; })}</div>
        </Card></div>
      </div>
      <Card title="Breakdown" sub={`by ${group}`} body={false} right={<Seg label="Group by" value={group} onChange={setGroup} options={[{ v: 'client', l: 'Client' }, { v: 'key', l: 'Key' }, { v: 'model', l: 'Model' }, { v: 'route', l: 'Virtual model' }]} />}>
        <div className="tw"><table className="tbl" style={{ minWidth: 900 }}>
          <thead><tr><th>{group === 'route' ? 'Virtual model' : group[0].toUpperCase() + group.slice(1)}</th><th className="r">Requests</th><th className="r">Tokens in</th><th className="r">Tokens out</th><th className="r">Success</th><th className="r">p95</th><th className="r">Provider cost</th><th className="r">Equivalent</th><th className="r">Billed</th></tr></thead>
          <tbody>{data.breakdown.map((b: any) => <tr key={b.name}><td className={group === 'model' || group === 'route' || group === 'key' ? 'mono fg' : 'fg'}>{b.name}</td><td className="r n">{fmtNum(b.requests)}</td><td className="r n">{fmtNum(b.tin)}</td><td className="r n">{fmtNum(b.tout)}</td><td className="r n">{fmtPct(b.requests ? b.ok / b.requests : null)}</td><td className="r n">{fmtMs(b.p95)}</td><td className="r n">{fmtUsd(b.cost)}</td><td className="r n">{fmtUsd(b.list_cost)}</td><td className="r n">{fmtUsd(b.billed)}</td></tr>)}
            <tr style={{ fontWeight: 600 }}><td>Total</td><td className="r n">{fmtNum(t.requests)}</td><td className="r n">{fmtNum(t.tin)}</td><td className="r n">{fmtNum(t.tout)}</td><td className="r n">{fmtPct(t.requests ? t.ok / t.requests : null)}</td><td className="r n">{fmtMs(t.p95)}</td><td className="r n">{fmtUsd(t.cost)}</td><td className="r n">{fmtUsd(t.list_cost)}</td><td className="r n">{fmtUsd(t.billed)}</td></tr>
          </tbody></table></div>
      </Card>
    </>}
  </>;
}
