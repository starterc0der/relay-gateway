import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  useApi, api, useAction, PageHead, Card, Icon, Loading, Empty, Field, Input, St, KeyState, stateView,
  fmtMs, ago, countdown, useTick, PROVIDER_COLOR, PROVIDER_NAME,
} from '../lib';
import { KeyPoolLive } from './Overview';

export function Health() {
  const { data, error, reload } = useApi('/api/admin/health');
  const { run, busy } = useAction();
  const nav = useNavigate();
  useTick(1000);
  if (!data) return <Loading error={error} />;
  const runAll = async () => { const r = await run(() => api('/api/admin/health/run', { body: {} })); if (r) { void reload(); } };
  const byProv = new Map<string, any[]>();
  data.keys.forEach((k: any) => byProv.set(k.provider, [...(byProv.get(k.provider) ?? []), k]));
  const minutes = Array.from({ length: 60 }, (_, i) => Math.floor(Date.now() / 60000) * 60000 - (59 - i) * 60000);

  return <>
    <PageHead title="Health Monitor" sub="Free key checks on a timer, a tiny probe when a key leaves cooldown, and the circuit-breaker state behind each decision.">
      <button className="btn" disabled={busy} onClick={runAll}><Icon n="refresh" />Run all checks now</button>
    </PageHead>
    {!data.monitorAlive && <div className="callout warn"><Icon n="warn" c="lg" /><span><b>The health worker is not running.</b> Keys are still judged by live traffic, but no checks or probes run. Start it with <span className="mono">npm run worker</span>.</span></div>}

    {!data.keys.length ? <Card><Empty icon="health" title="No keys to monitor" text="Add a provider key to start health checks." /></Card> : <>
      <div className="grid4" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(260px,1fr))' }}>
        {[...byProv].map(([p, ks]) => {
          const ok = ks.filter((k) => k.state === 'healthy').length, active = ks.filter((k) => k.state !== 'paused').length;
          const tone = !active ? 'off' : ok === active ? 'ok' : ok === 0 ? 'down' : 'warn';
          const bad = ks.filter((k) => !['healthy', 'paused'].includes(k.state));
          return <div key={p} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><i className="dot" style={{ background: PROVIDER_COLOR(p), borderRadius: 3 }} /><b className="fg">{PROVIDER_NAME[p] ?? p}</b>
              <span style={{ marginLeft: 'auto' }}><St tone={tone} icon={tone === 'ok' ? 'okCircle' : tone === 'down' ? 'crit' : 'warn'}>{tone === 'ok' ? 'Healthy' : tone === 'down' ? 'Outage' : tone === 'off' ? 'Paused' : 'Partial'}</St></span></div>
            <span className="t2">{ok} of {active} active keys serving</span>
            {bad.length > 0 && <span className="t3" style={{ fontSize: 12 }}>{bad.slice(0, 3).map((k) => `${k.label} ${stateView(k.state, k.reason).label.toLowerCase()}`).join(', ')}{bad.length > 3 ? ` +${bad.length - 3}` : ''}</span>}
            {tone === 'down' && <span className="tdown" style={{ fontSize: 12 }}>Every active key for this provider is out. Traffic moves to other targets in each chain.</span>}
          </div>;
        })}
      </div>

      <KeyPoolLive />

      <Card title="Check results" sub="last 60 minutes, one cell per minute" body={false} right={<button className="btn sm" disabled={busy} onClick={runAll}><Icon n="refresh" />Run all checks now</button>}>
        <div className="tw"><table className="tbl" style={{ minWidth: 1100 }}>
          <thead><tr><th>Key</th><th>Status</th><th style={{ width: 560 }}>Last 60 minutes</th><th className="r">Passed</th><th>Last check</th><th className="r">p50</th><th>Last result</th></tr></thead>
          <tbody>{data.keys.map((k: any) => {
            const by = new Map(k.grid.map((g: any) => [Number(g.t), g]));
            return <tr key={k.id} className="clickable" onClick={() => nav(`/keys/${k.id}`)}>
              <td><span className="mono fg">{k.label}</span><span className="sub">{k.tier}</span></td>
              <td><KeyState state={k.state} reason={k.reason} /></td>
              <td><div className="probe-grid">{minutes.map((m) => { const g: any = by.get(m); return <span key={m} className="grid-cell" title={`${new Date(m).toLocaleTimeString()} ${g ? (g.ok ? 'passed' : 'failed') + ` (${g.kind})` : 'no check'}`} style={{ background: g ? (g.ok ? 'var(--ok)' : 'var(--down)') : 'var(--line)' }} />; })}</div></td>
              <td className="r n">{k.passed} / {k.probes}</td>
              <td className="t2">{k.last ? ago(k.last.at) : '—'}</td>
              <td className="r n">{fmtMs(k.probeP50)}</td>
              <td>{k.last ? <St tone={k.last.ok ? 'ok' : 'down'} sq>{k.last.ok ? `${k.last.status} OK` : `${k.last.status || 'network'} ${(k.last.detail ?? '').slice(0, 40)}`}</St> : <span className="t3">pending</span>}</td>
            </tr>;
          })}</tbody></table></div>
        <div className="tfoot"><span style={{ display: 'flex', gap: 14 }}><span><span className="grid-cell" style={{ background: 'var(--ok)', height: 10 }} /> passed</span><span><span className="grid-cell" style={{ background: 'var(--down)', height: 10 }} /> failed</span><span><span className="grid-cell" style={{ background: 'var(--line)', height: 10 }} /> no check that minute</span></span></div>
      </Card>

      <Card title="Circuit breakers" sub={`${data.keys.length} keys`}>
        <div className="grid3" style={{ gridTemplateColumns: 'repeat(auto-fill,minmax(280px,1fr))' }}>
          {data.keys.map((k: any) => {
            const steps = Math.ceil(Math.log2(data.settings.cooldown_max_s / data.settings.cooldown_base_s)) + 1;
            const v = stateView(k.state, k.reason);
            const pos = { Closed: 0, 'Half-open': 2, Open: 1, Off: -1 }[v.circuit] ?? 0;
            const note = k.state === 'healthy' ? `${k.failures} of ${data.settings.failure_threshold} failures in ${data.settings.failure_window_s}s`
              : k.state === 'cooling' ? `Probe in ${countdown(k.until)} · backoff step ${Math.min(k.step + 1, steps)} of ${steps}`
              : k.state === 'exhausted' ? `Back at ${k.until ? new Date(k.until).toISOString().slice(11, 16) : '00:00'} UTC`
              : k.state === 'probing' ? 'Probing now' : k.state === 'paused' ? 'Paused: checks off' : 'Manual restore needed';
            return <div key={k.id} className="fcard" style={{ gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="mono fg" style={{ fontWeight: 500 }}>{k.label}</span><span style={{ marginLeft: 'auto' }}><St tone={v.tone} icon={v.icon}>{v.label}</St></span></div>
              <div className="seg" style={{ pointerEvents: 'none' }}>{['Closed', 'Open', 'Half-open'].map((c, i) => <button key={c} className={pos === i ? 'on' : ''}>{c}</button>)}</div>
              <span className="t3" style={{ fontSize: 12 }}>{note}</span>
            </div>;
          })}
        </div>
      </Card>
    </>}

    <ProbeSettings settings={data.settings} providers={data.probeProviders ?? []} onSaved={reload} />
  </>;
}

function ProbeSettings({ settings, providers, onSaved }: { settings: any; providers: { id: string; name: string; model: string; default: string }[]; onSaved: () => void }) {
  const init = () => ({ ...settings, probe_models: Object.fromEntries(providers.map((p) => [p.id, p.model])) });
  const [f, setF] = useState<any>(init);
  useEffect(() => setF(init()), [settings, providers]);
  const { run, busy } = useAction();
  const set = (k: string) => (v: string) => setF({ ...f, [k]: v });
  const steps: number[] = [];
  for (let s = Number(f.cooldown_base_s) || 30; s < Number(f.cooldown_max_s) && steps.length < 8; s *= 2) steps.push(s);
  steps.push(Number(f.cooldown_max_s));
  const fmt = (s: number) => (s >= 60 ? `${Math.round(s / 60)}m` : `${s}s`);
  return <Card title="Probe settings" sub="global for all keys">
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 820 }}>
      <div className="row" style={{ gap: 12 }}>
        <Field label="Check interval" style={{ flex: 1 }} hint="Free key check (no tokens)."><Input mono value={f.probe_interval_s} onChange={set('probe_interval_s')} unit="sec" /></Field>
        <Field label="Failures to cool down" style={{ flex: 1 }}><Input mono value={f.failure_threshold} onChange={set('failure_threshold')} unit="fails" /></Field>
        <Field label="Failure window" style={{ flex: 1 }}><Input mono value={f.failure_window_s} onChange={set('failure_window_s')} unit="sec" /></Field>
      </div>
      <Field label="Probe model per provider" hint="Used for the one 1-token request when a key leaves cooldown. Pick a small, fast model from that provider's catalog; empty uses the default shown. On OpenRouter use a :free model: each probe counts toward the key's free daily requests.">
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          {providers.map((p) => <Field key={p.id} label={p.name} style={{ flex: '1 1 220px' }}>
            <Input mono value={f.probe_models?.[p.id] ?? ''} placeholder={p.default} aria-label={`${p.name} probe model`} onChange={(v) => setF({ ...f, probe_models: { ...f.probe_models, [p.id]: v } })} />
          </Field>)}
        </div>
      </Field>
      <div className="row" style={{ gap: 12 }}>
        <Field label="First cooldown" style={{ flex: 1 }}><Input mono value={f.cooldown_base_s} onChange={set('cooldown_base_s')} unit="sec" /></Field>
        <Field label="Longest cooldown" style={{ flex: 1 }}><Input mono value={f.cooldown_max_s} onChange={set('cooldown_max_s')} unit="sec" /></Field>
      </div>
      <Field label="Cooldown and backoff schedule" hint="Each failed probe moves to the next step. A success resets it. A 429 with a reset time waits until that time instead.">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{steps.map((s, i) => <span key={i} className="tag mono">{fmt(s)}</span>)}</div>
      </Field>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="btn" onClick={() => setF(init())}>Reset</button>
        <button className="btn pri" disabled={busy} onClick={async () => { if (await run(() => api('/api/admin/health/settings', { method: 'PATCH', body: f }), 'Probe settings saved')) onSaved(); }}>Save settings</button>
      </div>
    </div>
  </Card>;
}
