// Client portal: separate sign-in, scoped to one client.
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Logo, AppCtx, api, Icon, Input, Kpi, Card, Loading, Empty, St, Secret, LineChart, Bar, Delta, delta, fmtNum, fmtPct, fmtDate, ago } from '../lib';
import { AuthShell } from './Auth';
import { GuardrailsCard } from './Guardrails';

export function Portal() {
  const [state, setState] = useState<'loading' | 'login' | 'in'>('loading');
  const [data, setData] = useState<any>(null);
  const [toast, setToast] = useState<string | null>(null);
  const theme = (() => { try { return localStorage.getItem('relay.theme'); } catch { return null; } })() as 'dark' | 'light' | null ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const load = useCallback(async () => {
    try { setData(await api('/api/portal/me')); setState('in'); } catch { setState('login'); }
  }, []);
  useEffect(() => { void load(); const t = setInterval(() => state === 'in' && load(), 30_000); return () => clearInterval(t); }, [load, state]);
  const ctx: any = { theme, toast: (t: string) => { setToast(t); setTimeout(() => setToast(null), 3000); }, refreshStatus: () => {}, live: false, status: { baseUrl: data?.baseUrl } };

  if (state === 'loading') return <div className={`rl ${theme}`} />;
  if (state === 'login') return <AppCtx.Provider value={ctx}><PortalLogin theme={theme} onDone={load} /></AppCtx.Provider>;
  return <AppCtx.Provider value={ctx}><PortalHome data={data} theme={theme} reload={load} />{toast && <div className={`rl ${theme}`} style={{ display: 'contents' }}><div className="toasts"><div className="toast"><Icon n="okCircle" c="tok" /><div><b>{toast}</b></div></div></div></div>}</AppCtx.Provider>;
}

function PortalLogin({ theme, onDone }: { theme: string; onDone: () => void }) {
  const [f, setF] = useState({ email: '', password: '' });
  const [err, setErr] = useState('');
  const submit = async (e: FormEvent) => { e.preventDefault(); setErr(''); try { await api('/api/portal/login', { body: f }); onDone(); } catch (e: any) { setErr(e.message); } };
  return <AuthShell theme={theme} title="Sign in to your portal" sub="See your usage, manage your API keys and check Relay status.">
    <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="fld"><label htmlFor="pe">Email</label><div className="inp"><Icon n="mail" /><input id="pe" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="username" required /></div></div>
      <div className="fld"><label htmlFor="pp">Password</label><Input id="pp" type="password" icon="lock" value={f.password} onChange={(v) => setF({ ...f, password: v })} autoComplete="current-password" required /></div>
      {err && <div className="callout down" role="alert"><Icon n="crit" />{err}</div>}
      <button className="btn pri" style={{ justifyContent: 'center', height: 40 }}>Sign in</button>
    </form>
    <div className="hr" /><p className="t3" style={{ fontSize: 12, textAlign: 'center' }}>No account? Ask the team that gave you your Relay key.</p>
  </AuthShell>;
}

function PortalHome({ data, theme, reload }: { data: any; theme: string; reload: () => void }) {
  const [newKey, setNewKey] = useState<string | null>(null);
  const [lang, setLang] = useState<'curl' | 'python' | 'js'>('curl');
  if (!data) return <Loading />;
  const c = data.client, cur = data.cur, prev = data.prev;
  const quota = c.monthly_token_quota ? data.quotaUsed / c.monthly_token_quota : null;
  const base = data.baseUrl || location.origin;
  const model = data.routes[0]?.name ?? 'smart';
  const key = newKey ?? data.keys.find((k: any) => k.status === 'active')?.prefix ?? 'YOUR_RELAY_KEY';
  const snippets = {
    curl: `curl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`,
    python: `from openai import OpenAI\n\nclient = OpenAI(base_url="${base}/v1", api_key="${key}")\nr = client.chat.completions.create(model="${model}", messages=[{"role": "user", "content": "Hello"}])\nprint(r.choices[0].message.content)`,
    js: `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "${base}/v1", apiKey: "${key}" });\nconst r = await client.chat.completions.create({ model: "${model}", messages: [{ role: "user", content: "Hello" }] });\nconsole.log(r.choices[0].message.content);`,
  };
  const allUp = !data.paused && data.routes.every((r: any) => r.uptime == null || r.uptime > 0.99);
  const hour = new Date().getHours();

  return <div className={`rl ${theme}`}>
    <div className="main" style={{ flex: '1 1 100%' }}>
      <header className="top">
        <div className="brand" style={{ padding: 0 }}><span className="mk"><Logo /></span>Relay <span className="t3" style={{ fontWeight: 400, marginLeft: 6 }}>Client portal</span></div>
        <div className="tsp" />
        <St tone={data.paused ? 'down' : allUp ? 'ok' : 'warn'} icon={data.paused ? 'pause' : allUp ? 'okCircle' : 'warn'}>{data.paused ? 'Service paused' : allUp ? 'All systems operational' : 'Degraded'}</St>
        <span className="av" title={c.name}>{c.name.slice(0, 2).toUpperCase()}</span>
        <button className="btn sm ghost" onClick={async () => { await api('/api/portal/logout', { body: {} }); location.reload(); }}>Sign out</button>
      </header>
      <div className="page">
        <div className="ph"><div><h1>Good {hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}, {c.name}</h1><p className="sub">Your usage, quota and keys in one place.</p></div></div>
        {c.status === 'suspended' && <div className="callout down"><Icon n="ban" c="lg" /><span>Your account is suspended. Requests are rejected. Contact your provider.</span></div>}
        <div className="grid4">
          <Kpi label="Requests, 24h" icon="pulse" value={fmtNum(cur.requests)} foot={<Delta d={delta(cur.requests, prev.requests)} good="neu" label="vs previous 24h" />} spark={data.series.map((r: any) => r.requests)} />
          <Kpi label="Tokens, 24h" icon="hash" value={fmtNum(cur.tin + cur.tout)} foot={<span className="sub2">{fmtNum(cur.tin)} in / {fmtNum(cur.tout)} out</span>} />
          <Kpi label="Success rate" icon="okCircle" value={cur.requests ? (cur.ok / cur.requests * 100).toFixed(1) : '—'} small={cur.requests ? '%' : undefined} foot={<span className="sub2">last 24h</span>} />
          <Kpi label="Monthly quota" icon="gauge" value={quota == null ? '∞' : Math.round(quota * 100)} small={quota == null ? 'no limit' : '%'} foot={<span className="sub2">{quota == null ? `${fmtNum(data.quotaUsed)} tokens used` : `${fmtNum(data.quotaUsed)} of ${fmtNum(c.monthly_token_quota)} tokens`}</span>} />
        </div>
        <div className="row">
          <div className="c8"><Card title="Your usage" sub="last 24 hours">{cur.requests ? <LineChart rows={data.series} label="Requests per hour" series={[{ key: 'requests', color: 'var(--tx2)', label: 'Requests' }]} /> : <Empty icon="usage" title="No requests in the last 24 hours" />}</Card></div>
          <div className="c4" style={{ flex: '1 1 320px' }}><Card title="Quota">
            {quota != null ? <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}><span className="n fg" style={{ fontSize: 18, fontWeight: 600 }}>{fmtNum(data.quotaUsed)} of {fmtNum(c.monthly_token_quota)} tokens</span><Bar pct={quota * 100} tone={quota > 0.9 ? 'd' : quota > 0.8 ? 'w' : 'a'} /><span className="t2">Resets on the 1st of each month (UTC). Need more? Contact your provider.</span></div> : <span className="t2">No monthly token limit.</span>}
            <div className="hr" style={{ margin: '14px 0' }} />
            <dl className="kv" style={{ gridTemplateColumns: '90px 1fr' }}><dt>Rate limit</dt><dd className="n">{c.rpm_limit ? `${c.rpm_limit} req/min` : 'none'}</dd><dt>Models</dt><dd className="mono">{data.routes.map((r: any) => r.name).join(', ') || 'none'}</dd></dl>
          </Card></div>
        </div>
        <Card title="Your API keys" sub="new keys are shown once" body={false} right={<button className="btn sm pri" onClick={async () => { const name = prompt('Label for the new key', 'prod'); if (!name) return; try { const r = await api('/api/portal/keys', { body: { name } }); setNewKey(r.key); reload(); } catch (e: any) { alert(e.message); } }}><Icon n="plus" />Create key</button>}>
          {newKey && <div className="cb2"><div className="callout warn"><Icon n="key" c="lg" /><div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}><b>Copy your new key now. It will not be shown again.</b><Secret value={newKey} /></div></div></div>}
          <table className="tbl"><thead><tr><th>Label</th><th>Key</th><th>Created</th><th>Last used</th><th /></tr></thead>
            <tbody>{data.keys.map((k: any) => <tr key={k.id}><td className="fg">{k.name}</td><td className="mono t2">{k.prefix}</td><td className="t2">{fmtDate(k.created_at)}</td><td className="t2">{ago(k.last_used_at)}</td>
              <td className="r">{k.status === 'active' ? <button className="btn sm dng" onClick={async () => { if (confirm(`Revoke ${k.name}? Requests using it fail immediately.`)) { await api(`/api/portal/keys/${k.id}`, { method: 'DELETE' }); reload(); } }}>Revoke</button> : <St tone="off">Revoked</St>}</td></tr>)}</tbody></table>
        </Card>
        <GuardrailsCard key={JSON.stringify(data.guardrails)} title="Your guardrails" sub="checked on every request from your keys" value={data.guardrails}
          onSave={async (g) => { await api('/api/portal/guardrails', { method: 'PUT', body: g }); reload(); }}
          note={data.guardrails.operator && <div className="callout"><Icon n="info" /><span>Your provider has also set guardrails for your account. Those always apply alongside yours.</span></div>} />
        <div className="row">
          <div className="c6"><Card title="Quickstart" sub="point your bot at one endpoint; Relay fails over for you">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="seg txt" style={{ alignSelf: 'flex-start' }}>{(['curl', 'python', 'js'] as const).map((l) => <button key={l} className={lang === l ? 'on' : ''} onClick={() => setLang(l)} style={{ fontFamily: 'inherit' }}>{l === 'js' ? 'JavaScript' : l === 'python' ? 'Python' : 'curl'}</button>)}</div>
              <div className="code" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{snippets[lang]}</div>
              <div><button className="btn sm" onClick={() => navigator.clipboard?.writeText(snippets[lang])}><Icon n="copy" />Copy snippet</button></div>
            </div>
          </Card></div>
          <div className="c6"><Card title="Relay status" sub={`updated ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.routes.map((r: any) => <div key={r.name} style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="fg">Model <span className="mono">{r.name}</span></span><span className="t3 n" style={{ marginLeft: 'auto' }}>{r.uptime == null ? 'no traffic yet' : `${fmtPct(r.uptime, 2)} of your requests served`}</span><St tone={r.uptime == null || r.uptime > 0.99 ? 'ok' : 'warn'}>{r.uptime == null || r.uptime > 0.99 ? 'Operational' : 'Degraded'}</St></div>)}
              <div className="hr" />
              <span className="sec">Recent incidents</span>
              {data.incidents.length ? data.incidents.map((i: any, k: number) => <div key={k}><b className="fg">{i.resolved_at ? 'Resolved' : 'Ongoing'}: {i.subject_id} unavailable</b><div className="t3" style={{ fontSize: 12 }}>{fmtDate(i.opened_at)}{i.resolved_at ? ` · ${Math.max(1, Math.round((+new Date(i.resolved_at) - +new Date(i.opened_at)) / 60000))} min` : ''}</div></div>) : <span className="t3">No incidents affecting you.</span>}
              <p className="t3" style={{ fontSize: 12 }}>Provider problems are absorbed by failover and only show here if your requests were affected.</p>
            </div>
          </Card></div>
        </div>
      </div>
    </div>
  </div>;
}
