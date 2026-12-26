import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  useApi, api, useAction, PageHead, Icon, KeyState, stateView, Drawer, Modal, Field, Input, Seg, Switch, Select, Loading, Empty,
  fmtPct, fmtMs, fmtNum, fmtUsd, ago, countdown, useTick, downloadCsv, PROVIDER_COLOR, PROVIDER_NAME,
} from '../lib';

const FILTERS = [
  { k: 'all', l: 'All', icon: '' },
  { k: 'healthy', l: 'Healthy', icon: 'okCircle' },
  { k: 'cooling', l: 'Rate-limited', icon: 'timer' },
  { k: 'exhausted', l: 'Daily limit', icon: 'timer' },
  { k: 'removed', l: 'Removed', icon: 'crit' },
  { k: 'paused', l: 'Paused', icon: 'pause' },
];

export function Keys() {
  const { data, error, reload } = useApi<any[]>('/api/admin/keys');
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [del, setDel] = useState<any>(null);
  const [menu, setMenu] = useState<number | null>(null);
  // the table scrolls sideways and would clip the menu, so it floats at the button's screen position instead
  const [menuAt, setMenuAt] = useState({ top: 0, right: 0 });
  const anchor = useRef<HTMLElement | null>(null);
  const place = () => { const r = anchor.current?.getBoundingClientRect(); if (r) setMenuAt({ top: r.bottom + 4, right: innerWidth - r.right }); };
  useEffect(() => { if (menu == null) return; addEventListener('scroll', place, true); addEventListener('resize', place); return () => { removeEventListener('scroll', place, true); removeEventListener('resize', place); }; }, [menu]);
  const { run } = useAction();
  const nav = useNavigate();
  useTick(1000);

  const rows = useMemo(() => (data ?? []).filter((k) => {
    const st = k.live?.state ?? k.status;
    if (filter !== 'all' && (filter === 'cooling' ? !['cooling', 'probing'].includes(st) : st !== filter)) return false;
    const s = q.toLowerCase();
    return !s || k.label.toLowerCase().includes(s) || k.last4.toLowerCase().includes(s) || k.tags.some((t: string) => t.toLowerCase().includes(s));
  }), [data, filter, q]);

  if (!data) return <Loading error={error} />;
  const count = (k: string) => data.filter((x) => { const st = x.live?.state ?? x.status; return k === 'all' || (k === 'cooling' ? ['cooling', 'probing'].includes(st) : st === k); }).length;
  const providers = new Set(data.map((k) => k.provider)).size;
  const selected = data.filter((k) => sel.has(k.id));
  const bulk = async (action: string) => {
    await run(async () => { for (const k of selected) await api(`/api/admin/keys/${k.id}/${action}`, { body: {} }); }, `${action === 'test' ? 'Tested' : action === 'pause' ? 'Paused' : 'Resumed'} ${selected.length} key(s)`);
    setSel(new Set()); void reload();
  };
  const act = async (k: any, action: string, label: string) => { setMenu(null); await run(() => api(`/api/admin/keys/${k.id}/${action}`, { body: {} }), `${label}: ${k.label}`); void reload(); };

  return <>
    <PageHead title="Provider Keys" sub={`${data.length} keys across ${providers} provider${providers === 1 ? '' : 's'}. ${count('healthy')} healthy, ${count('removed')} removed, ${count('paused')} paused, ${count('cooling') + count('exhausted')} resting.`}>
      <button className="btn" onClick={() => downloadCsv('relay-keys', rows.map((k) => ({ label: k.label, provider: k.provider, tier: k.tier, key: `…${k.last4}`, status: k.live?.state, priority: k.priority, weight: k.weight, tags: k.tags.join(' '), success_24h: k.success24h, tokens_24h: k.tokens24h, cost_month: k.monthCost, equivalent_month: k.monthListCost })))}><Icon n="download" />Export</button>
      <button className="btn pri" onClick={() => setParams({ add: '1' })}><Icon n="plus" />Add key</button>
    </PageHead>

    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      {FILTERS.map((f) => <button key={f.k} className={`chip${filter === f.k ? ' on' : ''}`} onClick={() => setFilter(f.k)}>{f.icon && <Icon n={f.icon} />}<span style={{ color: 'inherit' }}>{f.l} {count(f.k)}</span></button>)}
    </div>

    <section className="card" style={{ overflow: 'visible' }}>
      <div className="toolbar">
        <div className="inp" style={{ width: 260 }}><Icon n="search" /><input aria-label="Search keys" placeholder="Search label, key suffix, tag" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <span style={{ marginLeft: 'auto' }}><button className="btn sm" onClick={reload}><Icon n="refresh" />Refresh</button></span>
      </div>
      {selected.length > 0 && <div className="bulk">
        <span className="cb on"><Icon n="check" /></span><b>{selected.length} selected</b><span className="t2">{selected.map((k) => k.label).join(', ')}</span><span className="sp" />
        <button className="btn sm" onClick={() => bulk('test')}><Icon n="flask" />Test now</button>
        <button className="btn sm" onClick={() => bulk('pause')}><Icon n="pause" />Pause</button>
        <button className="btn sm" onClick={() => bulk('resume')}><Icon n="play" />Resume</button>
        <button className="btn sm ghost" onClick={() => setSel(new Set())}>Clear</button>
      </div>}
      {!data.length ? <div className="cb2"><Empty icon="key" title="No provider keys yet" text="Add an OpenRouter key to start routing traffic."><button className="btn pri" onClick={() => setParams({ add: '1' })}><Icon n="plus" />Add key</button></Empty></div> :
      <div className="tw"><table className="tbl" style={{ minWidth: 1180 }}>
        <thead><tr>
          <th scope="col" style={{ width: 32 }}><span className={`cb${sel.size && sel.size === rows.length ? ' on' : ''} clickable`} onClick={() => setSel(sel.size === rows.length ? new Set() : new Set(rows.map((k) => k.id)))}>{sel.size === rows.length && sel.size > 0 && <Icon n="check" />}</span></th>
          <th scope="col">Label</th><th scope="col">Provider</th><th scope="col">Key</th><th scope="col">Status</th><th scope="col">Circuit</th><th scope="col">Last check</th>
          <th scope="col" className="r">Success</th><th scope="col" className="r">Latency</th><th scope="col" className="r">Tokens</th><th scope="col">Free today / budget</th>
          <th scope="col">Prio</th><th scope="col">Weight</th><th scope="col">Tags</th><th scope="col" style={{ width: 40 }} />
        </tr></thead>
        <tbody>{rows.map((k) => {
          const l = k.live ?? {};
          const v = stateView(l.state ?? k.status, l.reason);
          const on = sel.has(k.id);
          return <tr key={k.id} className={`${on ? 'sel' : ''} clickable`} onClick={() => nav(`/keys/${k.id}`)}>
            <td onClick={(e) => { e.stopPropagation(); const s = new Set(sel); on ? s.delete(k.id) : s.add(k.id); setSel(s); }}><span className={`cb${on ? ' on' : ''}`}>{on && <Icon n="check" />}</span></td>
            <td><span className="lab">{k.label}</span><span className="sub">{k.tier === 'free' ? 'free tier' : 'paid'}</span></td>
            <td><span className="pv"><i className="pd" style={{ background: PROVIDER_COLOR(k.provider) }} />{PROVIDER_NAME[k.provider] ?? k.provider}</span></td>
            <td className="mono t2" style={{ fontSize: 12 }}>…{k.last4}</td>
            <td><KeyState state={l.state ?? k.status} reason={l.reason} />
              {l.until && <div><span className="rm" style={{ color: `var(--${v.tone})` }}><Icon n="timer" />{l.state === 'exhausted' ? `back ${new Date(l.until).toISOString().slice(11, 16)} UTC` : `retry in ${countdown(l.until)}`}</span></div>}
              {k.disabled_models?.length > 0 && <div className="sub twarn">{k.disabled_models.length} model(s) disabled</div>}</td>
            <td><span className="pv"><i className={`dot ${v.circuitTone}`} style={{ width: 7, height: 7 }} />{v.circuit}</span></td>
            <td className="t2">{l.lastCheckAt ? ago(l.lastCheckAt) : '—'}</td>
            <td className={`r n ${k.success24h == null ? 't3' : k.success24h >= 0.98 ? 'tok' : k.success24h >= 0.9 ? 'twarn' : 'tdown'}`}>{fmtPct(k.success24h)}</td>
            <td className="r n">{fmtMs(k.p50)}</td>
            <td className="r n">{fmtNum(k.tokens24h)}</td>
            <td>{k.tier === 'free' && l.freeLimit == null ? <span className="t3">{l.freeUsed ?? 0} req today · no daily cap</span>
              : k.tier === 'free'
              ? <div className="cell2"><div className={`tbar${l.freeUsed / l.freeLimit > 0.9 ? ' d' : l.freeUsed / l.freeLimit > 0.7 ? ' w' : ''}`}><i style={{ width: `${Math.min(100, (l.freeUsed / (l.freeLimit || 1)) * 100)}%` }} /></div><span>{l.freeUsed ?? 0} / {l.freeLimit ?? 50} req</span></div>
              : k.monthly_budget ? <div className="cell2"><div className={`tbar${k.monthCost / k.monthly_budget > 0.9 ? ' d' : ''}`}><i style={{ width: `${Math.min(100, (k.monthCost / k.monthly_budget) * 100)}%` }} /></div><span>{fmtUsd(k.monthCost)} / {fmtUsd(k.monthly_budget)}</span></div>
              : <span className="t3">{fmtUsd(k.monthCost)} this month</span>}</td>
            <td className="n t2">P{k.priority}</td>
            <td className="n t2">{k.weight}</td>
            <td>{k.tags.map((t: string) => <span key={t} className="tag" style={{ marginRight: 4 }}>{t}</span>)}</td>
            <td className="r" style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
              <button className="ibtn s" aria-label={`Actions for ${k.label}`} onClick={(e) => { anchor.current = e.currentTarget; place(); setMenu(menu === k.id ? null : k.id); }}><Icon n="more" /></button>
              {menu === k.id && <div className="tip" style={{ position: 'fixed', ...menuAt, display: 'flex', width: 190, zIndex: 30 }} onMouseLeave={() => setMenu(null)}>
                <button className="btn sm ghost" onClick={() => act(k, 'test', 'Tested')}><Icon n="flask" />Test now</button>
                {l.state === 'paused' ? <button className="btn sm ghost" onClick={() => act(k, 'resume', 'Resumed')}><Icon n="play" />Resume</button>
                  : <button className="btn sm ghost" onClick={() => act(k, 'pause', 'Paused')}><Icon n="pause" />Pause</button>}
                {['removed', 'cooling', 'exhausted'].includes(l.state) && <button className="btn sm ghost" onClick={() => act(k, 'restore', 'Restore requested')}><Icon n="undo" />Restore to pool</button>}
                <button className="btn sm ghost" onClick={() => nav(`/keys/${k.id}?rotate=1`)}><Icon n="refresh" />Rotate key</button>
                <button className="btn sm ghost tdown" onClick={() => { setMenu(null); setDel(k); }}><Icon n="trash" />Delete</button>
              </div>}
            </td>
          </tr>;
        })}</tbody>
      </table></div>}
      <div className="tfoot"><span>Showing {rows.length} of {data.length} keys</span></div>
    </section>

    {params.get('add') && <AddKeyDrawer onClose={() => setParams({})} onSaved={() => { setParams({}); void reload(); }} />}
    {del && <DeleteKeyModal k={del} onClose={() => setDel(null)} onDeleted={() => { setDel(null); void reload(); }} />}
  </>;
}

export function AddKeyDrawer({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { data: providers } = useApi<any[]>('/api/admin/providers', { poll: false });
  const [f, setF] = useState({ provider: 'openrouter', label: '', secret: '', tier: 'free', priority: '1', weight: '1', monthly_budget: '', tags: '', addToPool: true });
  const [test, setTest] = useState<any>(null);
  const { run, busy } = useAction();
  const set = (k: string) => (v: any) => setF({ ...f, [k]: v });

  const doTest = async () => {
    setTest({ pending: true });
    try { setTest(await api('/api/admin/keys/test', { body: { provider: f.provider, secret: f.secret } })); }
    catch (e: any) { setTest({ ok: false, error: { message: e.message } }); }
  };
  const save = async () => {
    const r = await run(() => api('/api/admin/keys', { body: { ...f, tags: f.tags.split(/[,\s]+/).filter(Boolean) } }), `Key ${f.label} added`);
    if (r) onSaved();
  };

  return <Drawer title="Add provider key" sub="Stored encrypted (AES-256-GCM). Shown once, then masked." onClose={onClose}
    footer={<><span className="t3" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Switch on={f.addToPool} onChange={set('addToPool')} label="Add to live pool" />Add to live pool after saving</span><span style={{ flex: 1 }} /><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !f.label || f.secret.length < 8} onClick={save}>Save key</button></>}>
    <Field label="1 · Provider"><Select label="Provider" value={f.provider} onChange={set('provider')} options={(providers ?? [{ id: 'openrouter', name: 'OpenRouter' }]).map((p) => ({ v: p.id, l: p.name }))} /></Field>
    <div className="row" style={{ gap: 12 }}>
      <Field label="Label" style={{ flex: 1 }} hint="Letters, digits, dash. e.g. or-free-01"><Input mono value={f.label} onChange={(v) => set('label')(v.replace(/\s/g, '-'))} placeholder="or-free-01" /></Field>
      <Field label="Tier" style={{ flex: 1 }} hint={f.tier !== 'free' ? 'Used for any model' : f.provider === 'groq' ? 'Every Groq model, within Groq’s free limits' : f.provider === 'nvidia' ? 'Every NVIDIA model, within the free rate limit' : 'Only used for :free models'}><Seg label="Tier" value={f.tier} onChange={set('tier')} options={[{ v: 'free', l: 'Free' }, { v: 'paid', l: 'Paid' }]} /></Field>
    </div>
    <Field label="2 · API key" hint={f.secret ? `After saving, Relay shows only …${f.secret.slice(-4)}.` : 'Paste once. It is never shown again.'}>
      <div className="inp mono"><Icon n="key" /><input type="password" autoComplete="off" value={f.secret} onChange={(e) => { set('secret')(e.target.value.trim()); setTest(null); }} placeholder={f.provider === 'groq' ? 'gsk_…' : f.provider === 'nvidia' ? 'nvapi-…' : 'sk-or-v1-…'} aria-label="API key" /></div>
    </Field>
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <button className="btn" disabled={f.secret.length < 8 || test?.pending} onClick={doTest}><Icon n="flask" />Test connection</button>
      <span className="t3" style={{ fontSize: 12 }}>Checks the key with the provider. Spends no tokens.</span>
    </div>
    {test && !test.pending && (test.ok
      ? <div className="callout ok"><Icon n="okCircle" c="lg" /><div><b>Connected</b> in {fmtMs(test.latencyMs)}.
          {test.freeDaily && <div className="t2">Free-model requests today: {test.freeDaily.used} / {test.freeDaily.limit} ({test.freeDaily.remaining} left, resets 00:00 UTC). This limit is shared by all keys of the same OpenRouter account.</div>}
          {test.creditsRemaining != null && <div className="t2">Key credit limit remaining: {fmtUsd(test.creditsRemaining)}</div>}
          {test.isFreeTier && f.tier === 'paid' && <div className="twarn">This account has never bought credits. Consider tier Free.</div>}</div></div>
      : <div className="callout down"><Icon n="crit" c="lg" /><div><b>Test failed</b><div className="t2">{test.error?.message ?? 'Unknown error'}</div></div></div>)}
    <div className="row" style={{ gap: 12 }}>
      <Field label="Priority (1 is first)" style={{ flex: 1 }}><Input mono value={f.priority} onChange={set('priority')} inputMode="numeric" /></Field>
      <Field label="Weight" style={{ flex: 1 }} hint="for weighted routing"><Input mono value={f.weight} onChange={set('weight')} inputMode="numeric" /></Field>
    </div>
    <div className="row" style={{ gap: 12 }}>
      <Field label="Monthly spend cap" style={{ flex: 1 }} hint="Alert at 90%. Optional."><Input mono value={f.monthly_budget} onChange={set('monthly_budget')} unit="$" inputMode="decimal" /></Field>
      <Field label="Tags" style={{ flex: 1 }} hint="Space or comma separated"><Input value={f.tags} onChange={set('tags')} placeholder="prod batch" /></Field>
    </div>
  </Drawer>;
}

export function DeleteKeyModal({ k, onClose, onDeleted }: { k: any; onClose: () => void; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState('');
  const { run, busy } = useAction();
  const { data } = useApi(`/api/admin/keys/${k.id}`, { poll: false });
  const inPool = (k.live?.state ?? k.status) === 'healthy';
  return <Modal title={`Delete key ${k.label}?`} icon="trash" tone="down" onClose={onClose}
    footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn dng" disabled={busy || confirm !== k.label} onClick={async () => { if (await run(() => api(`/api/admin/keys/${k.id}`, { method: 'DELETE', body: { confirm } }), `Deleted ${k.label}`)) onDeleted(); }}>Delete key</button></>}>
    <p>{PROVIDER_NAME[k.provider] ?? k.provider} · …{k.last4}. This permanently removes the key from Relay. Rotate instead if you only need a new secret.</p>
    <dl className="kv" style={{ gridTemplateColumns: '130px 1fr', margin: '14px 0' }}>
      <dt>Live traffic</dt><dd>{inPool ? 'In the live pool. Traffic moves to other keys.' : 'None. It is not in the live pool.'}</dd>
      <dt>Used by routes</dt><dd className="mono">{data ? (data.routes.map((r: any) => (r.position ? `${r.name} (fallback ${r.position})` : r.name)).join(', ') || 'none') : '…'}</dd>
      <dt>Request history</dt><dd>Kept until retention removes it; the key label stops resolving.</dd>
    </dl>
    <Field label={`Type ${k.label} to confirm`}><Input mono value={confirm} onChange={setConfirm} autoFocus /></Field>
  </Modal>;
}
