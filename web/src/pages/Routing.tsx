import { useEffect, useState } from 'react';
import {
  useApi, api, useAction, PageHead, Card, Icon, Loading, Empty, Field, Input, Select, St, Drawer, Switch,
  fmtPct, fmtMs, fmtUsd, PROVIDER_COLOR, PROVIDER_NAME,
} from '../lib';

const STRATEGIES = [
  { v: 'priority', l: 'Priority failover', d: 'Lowest priority number first, round robin among equals' },
  { v: 'round_robin', l: 'Round-robin', d: 'Rotate evenly to spread rate limits' },
  { v: 'weighted', l: 'Weighted', d: 'Split by key weight' },
  { v: 'latency', l: 'Lowest latency', d: 'Prefer the key with the best recent latency' },
  { v: 'cost', l: 'Lowest cost', d: 'Cheapest model in the chain first' },
];
const stratLabel = (s: string) => STRATEGIES.find((x) => x.v === s)?.l ?? s;

export function Routing() {
  const { data: routes, error, reload } = useApi<any[]>('/api/admin/routes');
  const [selId, setSelId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState<'routes' | 'catalog'>('routes');
  useEffect(() => { if (routes?.length && !routes.find((r) => r.id === selId)) setSelId(routes[0].id); }, [routes, selId]);
  if (!routes) return <Loading error={error} />;
  const sel = routes.find((r) => r.id === selId);

  return <>
    <PageHead title="Routing & Models" sub="Clients call a virtual model name. Each one maps to an ordered fallback chain of provider models.">
      <button className="btn pri" onClick={() => setCreating(true)}><Icon n="plus" />New virtual model</button>
    </PageHead>
    <div className="tabs">
      <a className={`tab${tab === 'routes' ? ' on' : ''}`} href="#" onClick={(e) => { e.preventDefault(); setTab('routes'); }}>Virtual models<span className="cnt">{routes.length}</span></a>
      <a className={`tab${tab === 'catalog' ? ' on' : ''}`} href="#" onClick={(e) => { e.preventDefault(); setTab('catalog'); }}>Model catalog</a>
    </div>
    {tab === 'catalog' ? <Catalog /> : !routes.length
      ? <Card><Empty icon="routing" title="No virtual models yet" text="Create one (for example smart) and pick which models serve it."><button className="btn pri" onClick={() => setCreating(true)}><Icon n="plus" />New virtual model</button></Empty></Card>
      : <div className="row" style={{ alignItems: 'flex-start' }}>
        <div style={{ flex: '0 0 300px', maxWidth: '100%' }}>
          <Card title="Virtual models" sub="what clients call">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {routes.map((r) => {
                const ready = r.targets.reduce((s: number, t: any) => s + t.healthy, 0);
                const out = r.targets.filter((t: any) => t.healthy === 0).length;
                return <a key={r.id} href="#" className={`fcard${r.id === selId ? ' ok' : ''}`} style={{ gap: 6, ...(r.id === selId ? { background: 'var(--accbg)', borderColor: 'var(--accln)' } : {}) }} onClick={(e) => { e.preventDefault(); setSelId(r.id); }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="mono fg" style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</span>
                    <span style={{ marginLeft: 'auto' }}>{!r.enabled ? <St tone="off" icon="pause">Disabled</St> : ready === 0 ? <St tone="down" icon="crit">No keys ready</St> : out ? <St tone="warn" icon="warn">{out} target{out > 1 ? 's' : ''} down</St> : <St tone="ok" icon="okCircle">Healthy</St>}</span></div>
                  <span className="t2" style={{ fontSize: 12 }}>{stratLabel(r.strategy)}</span>
                  <span className="t3" style={{ fontSize: 11.5 }}>{r.targets.map((t: any) => t.model).join(', then ')}</span>
                </a>;
              })}
              <button className="btn" style={{ justifyContent: 'center' }} onClick={() => setCreating(true)}><Icon n="plus" />New virtual model</button>
            </div>
          </Card>
        </div>
        <div style={{ flex: '1 1 640px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {sel && <RouteEditor key={sel.id} route={sel} onSaved={reload} />}
          <Simulate routes={routes} initial={sel?.name} />
        </div>
      </div>}
    {creating && <CreateRoute onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); setSelId(id); void reload(); }} />}
  </>;
}

function RouteEditor({ route, onSaved }: { route: any; onSaved: () => void }) {
  const [targets, setTargets] = useState<any[]>(route.targets.map((t: any) => ({ provider: t.provider, model: t.model, key_tier: t.key_tier, key_tag: t.key_tag ?? '' })));
  const [s, setS] = useState({ strategy: route.strategy, max_attempts: String(route.max_attempts), timeout_s: String(route.timeout_ms / 1000), first_s: route.first_token_ms ? String(route.first_token_ms / 1000) : '', description: route.description, enabled: route.enabled });
  const [adding, setAdding] = useState(false);
  const { run, busy } = useAction();
  const dirty = JSON.stringify(targets) !== JSON.stringify(route.targets.map((t: any) => ({ provider: t.provider, model: t.model, key_tier: t.key_tier, key_tag: t.key_tag ?? '' })))
    || s.strategy !== route.strategy || Number(s.max_attempts) !== route.max_attempts || Number(s.timeout_s) * 1000 !== route.timeout_ms || (s.first_s ? Number(s.first_s) * 1000 : null) !== (route.first_token_ms ?? null) || s.description !== route.description || s.enabled !== route.enabled;
  const move = (i: number, d: number) => { const t = [...targets]; [t[i], t[i + d]] = [t[i + d], t[i]]; setTargets(t); };
  const save = async () => {
    const ok = await run(() => api(`/api/admin/routes/${route.id}`, { method: 'PATCH', body: { targets: targets.map((t) => ({ ...t, key_tag: t.key_tag || null })), strategy: s.strategy, max_attempts: Number(s.max_attempts), timeout_ms: Math.round(Number(s.timeout_s) * 1000), first_token_ms: s.first_s.trim() ? Math.round(Number(s.first_s) * 1000) : null, description: s.description, enabled: s.enabled } }), `Saved ${route.name}`);
    if (ok) onSaved();
  };
  const del = async () => { if (confirm(`Delete virtual model ${route.name}? Clients calling it will get 404.`) && await run(() => api(`/api/admin/routes/${route.id}`, { method: 'DELETE' }), `Deleted ${route.name}`)) onSaved(); };

  return <>
    <Card title={<>Fallback chain: <span className="mono">{route.name}</span></>} sub="Relay tries targets top to bottom"
      right={<><button className="btn sm ghost" onClick={del}><Icon n="trash" />Delete</button><button className="btn pri sm" disabled={!dirty || busy || !targets.length} onClick={save}>Save changes</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {targets.map((t, i) => {
          const live = route.targets.find((x: any) => x.model === t.model && x.provider === t.provider && x.key_tier === t.key_tier);
          return <div key={`${t.provider}/${t.model}`} className="chain-step">
            <div className="chain-rail"><span className="chain-num">{i + 1}</span><span className="chain-line" /></div>
            <div className={`fcard${live?.healthy ? ' ok' : ''}`} style={{ gap: 10, marginBottom: 12, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' }}>
                <span className="sec" style={{ minWidth: 74, flex: 'none' }}>{i === 0 ? 'Primary' : `Fallback ${i}`}</span>
                <i className="dot" style={{ background: PROVIDER_COLOR(t.provider), borderRadius: 3, flex: 'none' }} />
                <span className="fg" style={{ fontWeight: 600, flex: 'none' }}>{PROVIDER_NAME[t.provider] ?? t.provider}</span>
                <span className="mono t2" title={t.model} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.model}</span>
                <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                  {live ? <St tone={live.healthy ? 'ok' : 'down'} icon={live.healthy ? 'okCircle' : 'crit'}>{live.healthy} of {live.total} healthy</St> : <St tone="off">unsaved</St>}
                  <span className="chain-sep" />
                  <button className="btn ghost sm chain-btn" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><Icon n="up" c="sm" /></button>
                  <button className="btn ghost sm chain-btn" aria-label="Move down" disabled={i === targets.length - 1} onClick={() => move(i, 1)}><Icon n="down" c="sm" /></button>
                  <button className="btn ghost sm chain-btn" aria-label="Remove target" onClick={() => setTargets(targets.filter((_, j) => j !== i))}><Icon n="trash" c="sm" /></button>
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="chain-tier"><Select label="Key tier" value={t.key_tier} onChange={(v) => setTargets(targets.map((x, j) => (j === i ? { ...x, key_tier: v } : x)))} options={[{ v: 'any', l: 'Any key' }, { v: 'free', l: 'Free keys' }, { v: 'paid', l: 'Paid keys' }]} /></span>
                {live && (live.keys.length ? live.keys.map((k: any) => <span key={k.id} className="chain-key"><Icon n={k.ready ? 'okCircle' : 'timer'} c={`sm ${k.ready ? 'tok' : 'twarn'}`} />{k.label}</span>)
                  : <span className="t3" style={{ fontSize: 11.5 }}>{t.model.endsWith(':free') ? 'No keys for this provider' : 'Paid model: free-tier keys are never used'}</span>)}
                {live && <span className="t3 n" style={{ marginLeft: 'auto', fontSize: 11.5 }}>{live.success == null ? 'no traffic in 24h' : `${fmtPct(live.success)} success · ${fmtMs(live.p50)} p50`}</span>}
              </div>
            </div>
          </div>;
        })}
        <div className="chain-step">
          <span className="chain-num add"><Icon n="plus" c="sm" /></span>
          <button className="fcard clickable chain-add" onClick={() => setAdding(true)}><Icon n="plus" /><span>Add fallback</span></button>
        </div>
      </div>
      <p className="t3" style={{ marginTop: 12, fontSize: 12 }}>Relay tries targets top to bottom. If every key of a target is unavailable, or the model host is down, it moves to the next. Use the arrows to reorder. Free-tier OpenRouter keys only serve models ending in <span className="mono">:free</span>; free Groq keys serve every Groq model.</p>
    </Card>

    <Card title={<>Route settings: <span className="mono">{route.name}</span></>} sub="applies to this virtual model">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Field label="Strategy (order of keys inside a target)">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(200px,1fr))', gap: 8 }}>
            {STRATEGIES.map((x) => <label key={x.v} className={`fcard clickable${s.strategy === x.v ? ' ok' : ''}`} style={s.strategy === x.v ? { background: 'var(--accbg)', borderColor: 'var(--accln)' } : undefined}>
              <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="radio" name="strategy" checked={s.strategy === x.v} onChange={() => setS({ ...s, strategy: x.v })} /><b className="fg">{x.l}</b></span>
              <span className="t3" style={{ fontSize: 12 }}>{x.d}</span></label>)}
          </div>
        </Field>
        <div className="row" style={{ gap: 12 }}>
          <Field label="Max attempts" style={{ flex: 1 }}><Input mono value={s.max_attempts} onChange={(v) => setS({ ...s, max_attempts: v })} unit="attempts" /></Field>
          <Field label="Request timeout" style={{ flex: 1 }} hint="Whole request; a streamed answer that has started is never cut"><Input mono value={s.timeout_s} onChange={(v) => setS({ ...s, timeout_s: v })} unit="seconds" /></Field>
          <Field label="First token within" style={{ flex: 1 }} hint="Streaming only. Slower tries move to the next model. Empty = off"><Input mono value={s.first_s} onChange={(v) => setS({ ...s, first_s: v.replace(/[^\d.]/g, '') })} placeholder="off" unit="seconds" /></Field>
          <Field label="Enabled" style={{ flex: 1 }}><div style={{ height: 34, display: 'flex', alignItems: 'center' }}><Switch on={s.enabled} onChange={(v) => setS({ ...s, enabled: v })} label="Route enabled" /></div></Field>
        </div>
        <Field label="Description"><Input value={s.description} onChange={(v) => setS({ ...s, description: v })} placeholder="What this model is for" /></Field>
        <p className="t3" style={{ fontSize: 12 }}>Circuit breaker thresholds and cooldowns are global: see Health Monitor › Probe settings.</p>
      </div>
    </Card>
    {adding && <ModelPicker taken={targets.map((t) => t.model)} onClose={() => setAdding(false)} onPick={(m) => { setTargets([...targets, { provider: m.provider, model: m.model, key_tier: m.is_free ? 'any' : 'paid', key_tag: '' }]); setAdding(false); }} />}
  </>;
}

function Simulate({ routes, initial }: { routes: any[]; initial?: string }) {
  const { data: clients } = useApi('/api/admin/filters', { poll: false });
  const [route, setRoute] = useState(initial ?? routes[0]?.name);
  const [client, setClient] = useState('');
  const [res, setRes] = useState<any>(null);
  const { run, busy } = useAction();
  useEffect(() => { if (initial) setRoute(initial); setRes(null); }, [initial]);
  return <Card title="Simulate a request" sub="which key, and why">
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="row" style={{ gap: 12, alignItems: 'flex-end' }}>
        <Field label="Virtual model" style={{ flex: 1 }}><Select mono label="Virtual model" value={route} onChange={setRoute} options={routes.map((r) => ({ v: r.name, l: r.name }))} /></Field>
        <Field label="As client" style={{ flex: 1 }}><Select label="Client" value={client} onChange={setClient} options={[{ v: '', l: 'Any client' }, ...(clients?.clients ?? []).map((c: any) => ({ v: c.id, l: c.name }))]} /></Field>
        <button className="btn pri" disabled={busy} onClick={async () => setRes(await run(() => api('/api/admin/routes/simulate', { body: { route, clientId: client ? Number(client) : undefined } })))}><Icon n="play" />Simulate</button>
      </div>
      {res && <>
        <div className="fcard" style={res.pick ? { background: 'var(--ok-bg)', borderColor: 'var(--ok-ln)' } : { background: 'var(--down-bg)', borderColor: 'var(--down-ln)' }}>
          {res.pick ? <><span className="t2">Would use</span><span className="mono fg" style={{ fontSize: 16, fontWeight: 600 }}>{res.pick.label}</span><span className="mono t3">{res.pick.model}</span></>
            : <><b className="tdown">No key could serve this request right now</b><span className="t2">The client would get 503 route_exhausted.</span></>}
        </div>
        <div className="tl">{res.lines.map((l: any, i: number) => <div className="tli" key={i} style={{ gridTemplateColumns: '24px 18px 1fr' }}><span className="tm">{i + 1}</span><div className="rail2"><i style={{ background: l.kind === 'ok' ? 'var(--ok)' : l.kind === 'skip' ? 'var(--warn)' : 'var(--tx3)' }} /><u /></div><div className="tb"><span className="fg">{l.text}</span></div></div>)}</div>
      </>}
    </div>
  </Card>;
}

function ModelPicker({ taken, onClose, onPick }: { taken: string[]; onClose: () => void; onPick: (m: any) => void }) {
  const [q, setQ] = useState('');
  const [free, setFree] = useState('true');
  const { data } = useApi(`/api/admin/models?q=${encodeURIComponent(q)}&free=${free}`, { poll: false });
  const [custom, setCustom] = useState('');
  const models = data?.models.filter((m: any) => !taken.includes(m.model)) ?? [];
  return <Drawer title="Add a model to the chain" sub="From the provider's catalog" onClose={onClose} wide>
    <div className="row" style={{ gap: 8 }}>
      <div className="inp" style={{ flex: 1 }}><Icon n="search" /><input autoFocus placeholder="Search models" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="seg txt"><button className={free === 'true' ? 'on' : ''} onClick={() => setFree('true')}>Free</button><button className={free === 'false' ? 'on' : ''} onClick={() => setFree('false')}>Paid</button><button className={free === '' ? 'on' : ''} onClick={() => setFree('')}>All</button></div>
    </div>
    {!data ? <Loading /> : !models.length ? <Empty icon="search" title="No models match" text={data.total ? '' : 'The catalog syncs from the provider when the worker starts. Use Model catalog › Sync now.'} /> :
      <div className="tw"><table className="tbl dense"><thead><tr><th>Model</th><th className="r" style={{ width: 1 }}>Context</th><th className="r" style={{ width: 1 }}>In $/1M</th><th className="r" style={{ width: 1 }}>Out $/1M</th><th style={{ width: 1 }} /></tr></thead>
        <tbody>{models.map((m: any) => <tr key={m.model}><td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}><span className="mono fg">{m.model}</span><span className="sub">{PROVIDER_NAME[m.provider] ?? m.provider} · {m.name}{m.is_free && m.ref_model ? ` · paid twin ${m.ref_model}` : ''}</span></td>
          <td className="r n t2">{m.context_length ? `${Math.round(m.context_length / 1000)}k` : '—'}</td><td className="r n">{m.is_free ? 'free' : fmtUsd(m.input_per_m)}</td><td className="r n">{m.is_free ? 'free' : fmtUsd(m.output_per_m)}</td>
          <td className="r"><button className="btn sm" onClick={() => onPick(m)}>Add</button></td></tr>)}</tbody></table></div>}
    <div className="hr" />
    <Field label="Or type a model ID" hint="Exactly as the provider names it, e.g. meta-llama/llama-3.3-70b-instruct:free"><div style={{ display: 'flex', gap: 8 }}><Input mono value={custom} onChange={setCustom} /><button className="btn" disabled={!custom.trim() || taken.includes(custom.trim())} onClick={() => onPick({ provider: 'openrouter', model: custom.trim(), is_free: custom.trim().endsWith(':free') })}>Add</button></div></Field>
  </Drawer>;
}

function CreateRoute({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const [name, setName] = useState('');
  const [strategy, setStrategy] = useState('round_robin');
  const [targets, setTargets] = useState<any[]>([]);
  const [picking, setPicking] = useState(false);
  const { run, busy } = useAction();
  return <>
    <Drawer title="New virtual model" sub="Clients send this name in the model field" onClose={onClose}
      footer={<><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !name || !targets.length} onClick={async () => { const r = await run(() => api('/api/admin/routes', { body: { name, strategy, targets } }), `Created ${name}`); if (r) onCreated(r.id); }}>Create</button></>}>
      <Field label="Name" hint="Lowercase, e.g. smart, fast, cheap"><Input mono value={name} onChange={(v) => setName(v.toLowerCase().replace(/[^a-z0-9._-]/g, ''))} placeholder="smart" autoFocus /></Field>
      <Field label="Strategy"><Select label="Strategy" value={strategy} onChange={setStrategy} options={STRATEGIES.map((s) => ({ v: s.v, l: s.l }))} /></Field>
      <Field label="Fallback chain" hint="Round-robin spreads free daily limits evenly across your free keys.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {targets.map((t, i) => <div key={i} className="fcard" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><span className="sec">{i === 0 ? 'Primary' : `Fallback ${i}`}</span><span className="mono fg" style={{ flex: 1, wordBreak: 'break-all' }}>{t.model}</span><button className="ibtn s" aria-label="Remove" onClick={() => setTargets(targets.filter((_, j) => j !== i))}><Icon n="x" /></button></div>)}
          <button className="btn" onClick={() => setPicking(true)}><Icon n="plus" />Add model</button>
        </div>
      </Field>
    </Drawer>
    {picking && <ModelPicker taken={targets.map((t) => t.model)} onClose={() => setPicking(false)} onPick={(m) => { setTargets([...targets, { provider: m.provider, model: m.model, key_tier: m.is_free ? 'any' : 'paid' }]); setPicking(false); }} />}
  </>;
}

function Catalog() {
  const [q, setQ] = useState('');
  const [free, setFree] = useState('');
  const [used, setUsed] = useState(false);
  const [page, setPage] = useState(1);
  const { data, reload } = useApi(`/api/admin/models?q=${encodeURIComponent(q)}&free=${free}&used=${used}&page=${page}`, { poll: false });
  const pages = data ? Math.max(1, Math.ceil(data.count / data.size)) : 1;
  const [edit, setEdit] = useState<any>(null);
  const { run, busy } = useAction();
  return <Card title="Model catalog" sub={data ? `${data.total} models synced from the provider · prices per 1M tokens` : ''} body={false}
    right={<><button className="btn sm" disabled={busy} onClick={async () => { await run(() => api('/api/admin/models/sync', { body: {} }), 'Catalog synced'); void reload(); }}><Icon n="refresh" />Sync now</button>
      <button className="btn sm ghost" disabled={busy} onClick={async () => { if (confirm('Drop all manual price overrides and resync?')) { await run(() => api('/api/admin/models/sync', { body: { reset: true } }), 'Reset to provider prices'); void reload(); } }}>Reset to provider defaults</button></>}>
    <div className="toolbar">
      <div className="inp" style={{ width: 260 }}><Icon n="search" /><input placeholder="Search models" aria-label="Search models" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
      <div className="seg txt"><button className={free === '' ? 'on' : ''} onClick={() => { setFree(''); setPage(1); }}>All</button><button className={free === 'true' ? 'on' : ''} onClick={() => { setFree('true'); setPage(1); }}>Free</button><button className={free === 'false' ? 'on' : ''} onClick={() => { setFree('false'); setPage(1); }}>Paid</button></div>
      <button className={`chip${used ? ' on' : ''}`} onClick={() => { setUsed(!used); setPage(1); }}>Used in routes</button>
    </div>
    {!data ? <Loading /> : <div className="tw"><table className="tbl dense"><thead><tr><th>Model</th><th>Provider</th><th className="r">Context</th><th className="r">Input $/1M</th><th className="r">Output $/1M</th><th>Equivalent pricing</th><th /></tr></thead>
      <tbody>{data.models.map((m: any) => <tr key={m.model}>
        <td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}><span className="mono fg">{m.model}</span>{m.used && <span className="tag" style={{ marginLeft: 6 }}>in use</span>}{m.override && <span className="tag" style={{ marginLeft: 6 }}>override</span>}</td>
        <td><span className="pv"><i className="pd" style={{ background: PROVIDER_COLOR(m.provider) }} />{PROVIDER_NAME[m.provider] ?? m.provider}</span></td>
        <td className="r n t2">{m.context_length ? `${Math.round(m.context_length / 1000)}k` : '—'}</td>
        {edit?.model === m.model ? <>
          <td className="r"><div className="inp mono" style={{ width: 100 }}><input value={edit.input_per_m} onChange={(e) => setEdit({ ...edit, input_per_m: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && setEdit(null)} aria-label="Input price per 1M tokens" /></div></td>
          <td className="r"><div className="inp mono" style={{ width: 100 }}><input value={edit.output_per_m} onChange={(e) => setEdit({ ...edit, output_per_m: e.target.value })} onKeyDown={(e) => e.key === 'Escape' && setEdit(null)} aria-label="Output price per 1M tokens" /></div></td>
          <td><div style={{ display: 'inline-flex', gap: 6 }}><button className="btn sm" onClick={() => setEdit(null)}>Cancel</button><button className="btn sm pri" disabled={busy} onClick={async () => { if (await run(() => api('/api/admin/models', { method: 'PATCH', body: { provider: m.provider, model: m.model, input_per_m: Number(edit.input_per_m), output_per_m: Number(edit.output_per_m) } }), 'Price saved')) { setEdit(null); void reload(); } }}>Save</button></div></td><td />
        </> : <>
          <td className="r n">{fmtUsd(m.input_per_m, true)}</td><td className="r n">{fmtUsd(m.output_per_m, true)}</td>
          <td className="t3 mono" style={{ fontSize: 11.5 }}>{m.is_free ? (m.ref_model ? `valued as ${m.ref_model}` : 'no paid twin: $0') : ''}</td>
          <td className="r"><button className="ibtn s" aria-label="Edit price" onClick={() => setEdit({ model: m.model, input_per_m: m.input_per_m, output_per_m: m.output_per_m })}><Icon n="edit" /></button></td>
        </>}
      </tr>)}</tbody></table></div>}
    {data && data.count > data.size && <nav className="pager" aria-label="Model catalog pages">
      <span className="t3">{(data.page - 1) * data.size + 1}–{Math.min(data.page * data.size, data.count)} of {data.count}</span>
      <button className="btn sm" disabled={page <= 1} onClick={() => setPage(page - 1)}><Icon n="chevLeft" />Previous</button>
      <span className="t2">Page {page} of {pages}</span>
      <button className="btn sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next<Icon n="chevRight" /></button>
    </nav>}
  </Card>;
}
