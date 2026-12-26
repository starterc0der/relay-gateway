import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useApi, useApp, rangeQuery, RANGE_LABEL, Kpi, Card, PageHead, Icon, Delta, StackChart, Legend, BarList, Empty, Loading, St,
  fmtNum, fmtUsd, fmtMs, fmtPct, fmtTime, fmtDateTime, delta, stateView, countdown, useTick, useKeyStream, SEV, ERROR_LABEL, PROVIDER_COLOR, PROVIDER_NAME, api, useAction, ago,
} from '../lib';

export function Overview() {
  const app = useApp();
  const { data, error, reload } = useApi(`/api/admin/overview?${rangeQuery(app)}`);
  const nav = useNavigate();
  if (!data) return <Loading error={error} />;
  if (!data.keys.length) return <Welcome />;
  const c = data.cur, p = data.prev, sp = data.spark;
  const rl = RANGE_LABEL[app.range];
  const succ = c.requests ? c.ok / c.requests : null;
  const states = data.keys.map((k: any) => k.state);
  const healthy = states.filter((s: string) => s === 'healthy').length;
  const counts = (['cooling', 'exhausted', 'removed', 'paused'] as const).map((s) => [s, states.filter((x: string) => x === s).length] as const).filter(([, n]) => n);
  const ac = Object.fromEntries(data.alertCounts.map((a: any) => [a.severity, a.n]));
  const openAlerts = (ac.critical ?? 0) + (ac.warning ?? 0) + (ac.info ?? 0);
  const t = data.throughput;
  const tSum = (k: string) => t.reduce((s: number, r: any) => s + r[k], 0);

  return <>
    <PageHead title="Overview" sub={`Fleet health, traffic and spend across your key pool. Updated ${fmtTime(new Date())}.`}>
      <button className="btn pri" onClick={() => nav('/keys?add=1')}><Icon n="plus" />Add key</button>
    </PageHead>

    <div className="grid4">
      <Kpi label="Total requests" icon="pulse" value={fmtNum(c.requests)} foot={<Delta d={delta(c.requests, p.requests)} good="neu" label={`vs previous ${rl}`} />} spark={sp.map((r: any) => r.requests)} />
      <Kpi label="Success rate" icon="okCircle" value={succ == null ? '—' : (succ * 100).toFixed(2)} small={succ == null ? undefined : '%'} color="var(--ok)"
        foot={<Delta d={succ != null && p.requests ? succ - p.ok / p.requests : null} label={`vs previous ${rl}`} />} spark={sp.map((r: any) => (r.requests ? r.ok / r.requests : null))} />
      <Kpi label="Tokens in / out" icon="hash" value={fmtNum(c.tin)} small={`/ ${fmtNum(c.tout)}`} foot={<Delta d={delta(c.tin + c.tout, p.tin + p.tout)} good="neu" label={`vs previous ${rl}`} />} spark={sp.map((r: any) => r.tin + r.tout)} />
      <Kpi label="Cost" icon="dollar" value={fmtUsd(c.cost)}
        foot={<div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}><span className="dl neu" title="What these tokens would cost at paid model prices">{fmtUsd(c.list_cost)} equivalent</span><span className="sub2">at paid model prices</span></div>}
        spark={sp.map((r: any) => r.list_cost)} />
      <Kpi label="Latency p50 / p95" icon="gauge" value={fmtMs(c.p50)} small={`/ ${fmtMs(c.p95)}`} foot={<Delta d={delta(c.p95, p.p95)} good="down" label={`p95 vs previous ${rl}`} />} spark={sp.map((r: any) => r.p95)} />
      <Kpi label="Failover count" icon="bolt" value={fmtNum(c.failovers)} color="var(--cool)" foot={<div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span className="dl neu">{c.failovers ? `1 in ${Math.round(c.requests / c.failovers)}` : 'none'}</span><span className="sub2">answered on a later try</span></div>} spark={sp.map((r: any) => r.failovers)} />
      <Kpi label="Healthy keys" icon="key" value={`${healthy}/${data.keys.length}`} tone={healthy === 0 ? 'down' : healthy < data.keys.length ? 'warn' : ''}
        foot={<span className="sub2">{counts.length ? counts.map(([s, n]) => `${n} ${stateView(s).label.toLowerCase()}`).join(' · ') : 'all keys in the live pool'}</span>} />
      <Kpi label="Open alerts" icon="bell" value={openAlerts} tone={ac.critical ? 'down' : openAlerts ? 'warn' : ''}
        foot={<span className="sub2">{openAlerts ? `${ac.critical ?? 0} critical · ${ac.warning ?? 0} warning · ${ac.info ?? 0} info` : 'nothing needs you'}</span>} />
    </div>

    <div className="row">
      <div className="c8">
        <Card title="Live throughput" sub="requests per minute, last 60 min" right={<span className="live"><i className="pdot" />{app.live ? 'Streaming' : 'Paused'}</span>}>
          {tSum('success') + tSum('failed_over') + tSum('failed') === 0
            ? <Empty icon="pulse" title="No traffic in the last hour" text="Requests appear here as clients call Relay." />
            : <StackChart rows={t} label="Requests per minute over the last 60 minutes" series={[{ key: 'success', color: 'var(--ok)', label: 'Success' }, { key: 'failed_over', color: 'var(--fo)', label: 'Failed over' }, { key: 'failed', color: 'var(--down)', label: 'Failed' }]} />}
          <div style={{ marginTop: 6 }}><Legend items={[{ color: 'var(--ok)', label: 'Success' }, { color: 'var(--fo)', label: 'Failed over (served by another key)' }, { color: 'var(--down)', label: 'Failed' }]} /></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 12, marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
            {[
              ['Peak', `${Math.max(0, ...t.map((r: any) => r.success + r.failed_over + r.failed))} /min`, ''],
              ['Failed over (60 min)', fmtNum(tSum('failed_over')), ''],
              ['Failed (60 min)', fmtNum(tSum('failed')), fmtPct(tSum('failed') / Math.max(1, tSum('success') + tSum('failed_over') + tSum('failed')))],
              ['Live p95 (5 min)', fmtMs(data.liveP95), ''],
            ].map(([l, v, s]) => <div key={l}><div className="t3" style={{ fontSize: 11.5 }}>{l}</div><div className="n fg" style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>{v}</div><div className="t3 n" style={{ fontSize: 11 }}>{s || ' '}</div></div>)}
          </div>
        </Card>
      </div>
      <div className="c4" style={{ flex: '1 1 360px' }}>
        <RecentAlerts alerts={data.alerts} onChange={reload} />
      </div>
    </div>

    <KeyPoolLive />

    <div className="row">
      <div className="c4">
        <Card title="Top clients by tokens" sub={rl}>
          {data.topClients.length ? <BarList items={data.topClients.map((c: any) => ({ name: <a href={`/clients/${c.id}`} onClick={(e) => { e.preventDefault(); nav(`/clients/${c.id}`); }}>{c.name}</a>, value: c.tokens }))} /> : <Empty icon="clients" title="No client traffic" />}
        </Card>
      </div>
      <div className="c4">
        <Card title="Model and provider mix" sub={`share of tokens, ${rl}`}>
          <ModelMix mix={data.mix} />
        </Card>
      </div>
      <div className="c4">
        <Card title="Error breakdown" sub={`upstream attempts, ${rl}`}>
          {data.errors.length ? <BarList cols="150px 1fr 56px" items={data.errors.map((e: any, i: number) => ({ name: <span style={{ display: 'flex', alignItems: 'center', gap: 7, color: 'var(--tx2)' }}><Icon n={ERROR_LABEL[e.cls]?.icon ?? 'info'} />{ERROR_LABEL[e.cls]?.label ?? e.cls}</span>, value: e.n, tone: i === 0 ? 'd' : 'n' }))} />
            : <Empty icon="okCircle" title="No upstream errors" />}
        </Card>
      </div>
    </div>
  </>;
}

function ModelMix({ mix }: { mix: any[] }) {
  if (!mix.length) return <Empty icon="usage" title="No usage yet" />;
  const total = mix.reduce((s, m) => s + m.tokens, 0) || 1;
  const byProv = new Map<string, number>();
  mix.forEach((m) => byProv.set(m.provider, (byProv.get(m.provider) ?? 0) + m.tokens));
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
    {byProv.size > 1 && <><div className="stack" role="img" aria-label="Token share by provider">{[...byProv].map(([p, n]) => <i key={p} style={{ width: `${(n / total) * 100}%`, background: PROVIDER_COLOR(p) }} title={`${PROVIDER_NAME[p] ?? p} ${((n / total) * 100).toFixed(1)}%`} />)}</div>
    <Legend items={[...byProv].map(([p, n]) => ({ color: PROVIDER_COLOR(p), label: <>{PROVIDER_NAME[p] ?? p} <b className="n fg" style={{ fontWeight: 500 }}>{((n / total) * 100).toFixed(1)}%</b></> }))} />
    <div className="hr" /></>}
    <BarList cols="1fr 80px 48px" fmt={(n) => `${((n / total) * 100).toFixed(1)}%`} items={mix.slice(0, 6).map((m) => ({
      name: <span className="mono" style={{ fontSize: 12 }} title={`${m.model} · cost ${fmtUsd(m.cost)} · equivalent ${fmtUsd(m.list_cost)}`}>{m.model}</span>, value: m.tokens, tone: 'n',
    }))} />
  </div>;
}

function RecentAlerts({ alerts, onChange }: { alerts: any[]; onChange: () => void }) {
  const nav = useNavigate();
  const { run } = useAction();
  return <Card title="Recent alerts" sub="last 5" body={false} right={<a href="/alerts" onClick={(e) => { e.preventDefault(); nav('/alerts'); }} style={{ fontSize: 12 }}>View all</a>}>
    {!alerts.length ? <div className="cb2"><Empty icon="bell" title="No alerts" text="Key, quota and latency alerts show up here." /></div> : <div>
      {alerts.map((a) => {
        const s = SEV[a.severity];
        const done = a.status !== 'open';
        return <div key={a.id} className={`al${done ? ' ack' : ''} clickable`} onClick={() => nav(`/alerts?id=${a.id}`)}>
          <span className={`ai ${s.cls}`}><Icon n={s.icon} /></span>
          <div className="am"><b>{a.title}</b><span>{fmtDateTime(a.opened_at)} · {a.status === 'resolved' ? `resolved ${ago(a.resolved_at)}` : a.status === 'acknowledged' ? `acknowledged by ${a.acked_by}` : 'open'}</span></div>
          {done ? <button className="btn sm ghost" disabled aria-label={a.status}><Icon n="check" c="sm" />{a.status === 'resolved' ? 'Resolved' : "Ack'd"}</button>
            : <button className="btn sm" onClick={(e) => { e.stopPropagation(); void run(() => api(`/api/admin/alerts/${a.id}/ack`, { body: {} }), 'Alert acknowledged').then(onChange); }}>Acknowledge</button>}
        </div>;
      })}
    </div>}
  </Card>;
}

/** Key pool health, fed by the SSE stream: snapshot every minute + instant changes. */
export function KeyPoolLive() {
  const { keys, connected, lastAt, lastEvent } = useKeyStream();
  const nav = useNavigate();
  const prev = useRef(new Map<number, string>());
  const [flip, setFlip] = useState<number | null>(null);
  // open the tooltip leftwards when a 232px box would run past the window's right edge
  const aim = (e: React.SyntheticEvent<HTMLElement>, id: number) => setFlip(e.currentTarget.getBoundingClientRect().left + 240 > innerWidth - 8 ? id : null);
  useEffect(() => { keys?.forEach((k) => prev.current.set(k.id, k.state)); }, [keys]);
  useTick(1000);
  return <Card title="Key pool health" sub={keys ? `${keys.length} keys · live status` : 'connecting…'}
    right={<span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span className={`st ${connected ? 'ok' : 'warn'}`} title="Server-sent events: full snapshot every 60 s, plus every state change the moment it happens"><Icon n={connected ? 'okCircle' : 'refresh'} />{connected ? `Live · updated ${lastAt ? ago(lastAt) : '…'}` : 'Reconnecting'}</span>
      <button className="btn sm ghost" onClick={() => nav('/health')}><Icon n="health" />Health monitor</button>
    </span>}>
    {!keys ? <div className="tiles">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="tile" style={{ borderStyle: 'dashed' }}><div className="skel" style={{ width: '60%' }} /><div className="skel" style={{ width: '40%', height: 10 }} /></div>)}</div> : <>
      <div className="tiles">
        {keys.map((k) => {
          const v = stateView(k.state, k.reason);
          const foot = k.state === 'healthy' ? `${k.success1h == null ? 'idle' : fmtPct(k.success1h)}${k.p50 ? ' · ' + fmtMs(k.p50) : ''}`
            : k.until ? (k.state === 'exhausted' ? `back ${new Date(k.until).toISOString().slice(11, 16)} UTC` : `retry ${countdown(k.until)}`)
            : k.state === 'removed' ? `removed ${ago(k.since)}` : k.state === 'paused' ? 'out of pool' : '';
          const was = prev.current.get(k.id);
          return <div key={`${k.id}-${k.state}`} className={`tile ${v.tone} clickable${was && was !== k.state ? ' changed' : ''}${flip === k.id ? ' flip' : ''}`} style={{ ['--flash' as any]: `var(--${v.tone})` }} tabIndex={0} onClick={() => nav(`/keys/${k.id}`)}
            onMouseEnter={(e) => aim(e, k.id)} onFocus={(e) => aim(e, k.id)}>
            <div className="a"><i className="dot" style={{ background: PROVIDER_COLOR(k.provider), borderRadius: 2 }} />{k.label}</div>
            <div className="b"><Icon n={v.icon} /><span>{v.label}</span></div>
            <span className="n t3" style={{ fontSize: 11 }}>{foot}</span>
            <div className="tip" style={{ top: 'calc(100% + 6px)' }}>
              <span className="mono fg" style={{ fontWeight: 500 }}>{k.label} · {PROVIDER_NAME[k.provider] ?? k.provider} · {k.tier}</span>
              <St tone={v.tone} icon={v.icon}>{v.label}</St>
              {k.reason && <span className="t2">Reason: {k.reason.replace(/_/g, ' ')}</span>}
              <span className="t2">Circuit {v.circuit}{k.step ? ` · backoff step ${k.step + 1}` : ''}{k.failures ? ` · ${k.failures} recent failures` : ''}</span>
              {k.tier === 'free' && <span className="t3">Free requests today: {k.freeUsed}{k.freeLimit != null ? ` / ${k.freeLimit}` : ' (no daily cap)'}</span>}
              <span className="t3">Last check {k.lastCheckAt ? ago(k.lastCheckAt) : 'pending'}{k.lastCheckMs ? ` · ${fmtMs(k.lastCheckMs)}` : ''}</span>
            </div>
          </div>;
        })}
      </div>
      <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
        <Legend items={[{ color: 'var(--ok)', label: 'Healthy' }, { color: 'var(--warn)', label: 'Probing or daily limit' }, { color: 'var(--cool)', label: 'Rate-limited, cooling down' }, { color: 'var(--down)', label: 'Removed' }, { color: 'var(--off)', label: 'Paused' }]} />
        {lastEvent && <span className="t3" style={{ marginLeft: 'auto', fontSize: 12 }}>Last change: key #{lastEvent.keyId} {lastEvent.from ?? '—'} → {lastEvent.to} · {ago(lastEvent.at)}</span>}
      </div>
    </>}
  </Card>;
}

function Welcome() {
  const nav = useNavigate();
  const app = useApp();
  const { data: routes } = useApi('/api/admin/routes', { poll: false });
  const { data: clients } = useApi(`/api/admin/clients?${rangeQuery(app)}`, { poll: false });
  const steps = [
    { done: true, title: 'Create your workspace', text: 'Owner account created.', btn: null },
    { done: false, title: 'Add your first provider key', text: 'Paste an OpenRouter key (free keys work with :free models). It is stored encrypted and shown masked.', btn: ['Add provider key', '/keys?add=1', 'plus'] },
    { done: !!routes?.length, title: 'Create a virtual model', text: 'A name clients call (e.g. smart) mapped to an ordered chain of models.', btn: ['Open Routing', '/routing', 'routing'] },
    { done: !!clients?.clients?.length, title: 'Create your first client', text: 'A client is one bot owner. They get one Relay API key and call one endpoint.', btn: ['Create client', '/clients?create=1', 'clients'] },
  ];
  const n = steps.filter((s) => s.done).length;
  const cur = steps.findIndex((s) => !s.done);
  return <>
    <PageHead title="Welcome to Relay" sub="Your workspace is empty. A few steps and Relay is routing live traffic." />
    <Card title="Get started" sub="setup checklist" body={false} right={<div style={{ width: 200, display: 'flex', alignItems: 'center', gap: 12 }}><span className="n fg" style={{ fontWeight: 600 }}>{n} of {steps.length}</span><div className="bar a" style={{ width: '100%' }}><i style={{ width: `${(n / steps.length) * 100}%` }} /></div></div>}>
      {steps.map((s, i) => <div key={i} className={`step${s.done ? ' done' : i === cur ? ' cur' : ''}`}>
        <span className="sn">{s.done ? <Icon n="check" /> : i + 1}</span>
        <div style={{ flex: 1, minWidth: 0 }}><div className="fg" style={{ fontWeight: 600 }}>{s.title}</div><div className="t2" style={{ marginTop: 2, maxWidth: 560 }}>{s.text}</div></div>
        <div>{s.done ? <St tone="ok" icon="check">Done</St> : s.btn && <button className={`btn${i === cur ? ' acc' : ''}`} onClick={() => nav(s.btn![1])}><Icon n={s.btn[2]} />{s.btn[0]}</button>}</div>
      </div>)}
    </Card>
    <Card title="How Relay routes a request">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        {[['1 · Client', 'Your chatbot', 'POST /v1/chat/completions'], ['2 · Relay', 'Picks a healthy key', 'skips cooling / exhausted keys'], ['3 · Provider', 'Forwards and returns', 'fails over on error']].map(([a, b, c], i) => <div key={a} style={{ display: 'contents' }}>
          {i > 0 && <span className="t3"><Icon n="arrow" c="lg" /></span>}
          <div className="fcard" style={{ width: 200 }}><span className="sec">{a}</span><span className="fg" style={{ fontWeight: 500 }}>{b}</span><span className="mono t3" style={{ fontSize: 11.5 }}>{c}</span></div>
        </div>)}
      </div>
    </Card>
  </>;
}
