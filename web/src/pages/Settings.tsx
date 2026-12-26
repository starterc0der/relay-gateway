import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  useApi, api, useAction, useApp, PageHead, Card, Icon, Loading, Field, Input, Select, Switch, St, Modal, Secret,
  fmtDateTime, ago, initials,
} from '../lib';

const SECTIONS = [['team', 'Team and roles'], ['security', 'Security'], ['audit', 'Audit log'], ['retention', 'Data retention'], ['billing', 'Pricing and billing'], ['workspace', 'Workspace and API'], ['danger', 'Danger zone']];

export function Settings() {
  const { data, error, reload } = useApi('/api/admin/settings', { poll: false });
  const loc = useLocation();
  useEffect(() => { if (loc.hash) setTimeout(() => document.getElementById(loc.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' }), 100); }, [loc.hash, data]);
  if (!data) return <Loading error={error} />;
  return <>
    <PageHead title="Settings" sub={`Team, security, retention and billing for the ${data.settings.workspace_name} workspace.`} />
    <div className="row" style={{ alignItems: 'flex-start' }}>
      <div style={{ flex: '0 0 200px', position: 'sticky', top: 16 }}>
        <div className="card" style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {SECTIONS.map(([id, l]) => <a key={id} className={`nav${loc.hash === `#${id}` ? ' on' : ''}`} href={`#${id}`} style={{ height: 34 }}>{l}</a>)}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, flex: '1 1 760px', minWidth: 0 }}>
        <Team data={data} reload={reload} />
        <Security data={data} reload={reload} />
        <Audit />
        <div className="row">
          <div className="c6"><Retention s={data.settings} reload={reload} /></div>
          <div className="c6"><Billing s={data.settings} reload={reload} /></div>
        </div>
        <Workspace s={data.settings} reload={reload} />
        <Danger s={data.settings} reload={reload} />
      </div>
    </div>
  </>;
}

function useSave(reload: () => void) {
  const { run, busy } = useAction();
  return { busy, save: async (patch: any, msg = 'Settings saved') => { if (await run(() => api('/api/admin/settings', { method: 'PATCH', body: patch }), msg)) reload(); } };
}

function Team({ data, reload }: { data: any; reload: () => void }) {
  const { me } = useApp();
  const [invite, setInvite] = useState(false);
  const [f, setF] = useState({ name: '', email: '', role: 'admin' });
  const [pw, setPw] = useState<string | null>(null);
  const { run } = useAction();
  const owner = me?.role === 'owner';
  return <section id="team" className="card">
    <div className="ch"><span className="ct">Team and roles</span><span className="cs">Owner, Admin, Viewer</span>{owner && <div className="r"><button className="btn sm pri" onClick={() => setInvite(true)}><Icon n="plus" />Invite member</button></div>}</div>
    <div className="tw"><table className="tbl"><thead><tr><th style={{ width: '32%' }}>Member</th><th>Role</th><th>Two-factor</th><th>Last active</th><th /></tr></thead>
      <tbody>{data.users.map((u: any) => <tr key={u.id}>
        <td><div style={{ display: 'flex', alignItems: 'center', gap: 10 }}><span className="av" style={{ width: 28, height: 28, borderRadius: 9, fontSize: 11, flex: 'none' }}>{initials(u.name)}</span><div><span className="fg" style={{ fontWeight: 500 }}>{u.name}{u.id === data.me && ' (you)'}</span><span className="sub">{u.email}</span></div></div></td>
        <td>{owner && u.id !== data.me ? <div style={{ width: 120 }}><Select label="Role" value={u.role} onChange={async (role) => { await run(() => api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { role } }), 'Role changed'); reload(); }} options={[{ v: 'owner', l: 'Owner' }, { v: 'admin', l: 'Admin' }, { v: 'viewer', l: 'Viewer' }]} /></div> : <span className="chip" style={{ height: 26, textTransform: 'capitalize' }}>{u.role}</span>}</td>
        <td>{u.totp_enabled ? <St tone="ok" icon="shield">Enabled</St> : <St tone="warn" icon="warn">Not enabled</St>}</td>
        <td className="t2">{u.last_active ? ago(u.last_active) : 'never'}</td>
        <td className="r">{owner && u.id !== data.me && <button className="btn sm ghost" onClick={async () => { if (confirm(`Remove ${u.email}?`)) { await run(() => api(`/api/admin/users/${u.id}`, { method: 'DELETE' }), 'Member removed'); reload(); } }}><Icon n="trash" />Remove</button>}</td>
      </tr>)}</tbody></table></div>
    {invite && <Modal title="Invite member" icon="clients" onClose={() => { setInvite(false); setPw(null); }}
      footer={pw ? <button className="btn pri" onClick={() => { setInvite(false); setPw(null); setF({ name: '', email: '', role: 'admin' }); }}>Done</button>
        : <><button className="btn" onClick={() => setInvite(false)}>Cancel</button><button className="btn pri" onClick={async () => { const r = await run(() => api('/api/admin/users', { body: f }), 'Member added'); if (r) { setPw(r.password); reload(); } }}>Invite</button></>}>
      {pw ? <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}><p>Share this temporary password with {f.email}. It is shown once; they should change it after signing in.</p><Secret value={pw} /></div>
        : <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
          <Field label="Name"><Input value={f.name} onChange={(v) => setF({ ...f, name: v })} /></Field>
          <Field label="Email"><Input value={f.email} onChange={(v) => setF({ ...f, email: v })} type="email" /></Field>
          <Field label="Role" hint="Viewers can see everything but change nothing."><Select label="Role" value={f.role} onChange={(v) => setF({ ...f, role: v })} options={[{ v: 'admin', l: 'Admin' }, { v: 'viewer', l: 'Viewer' }, { v: 'owner', l: 'Owner' }]} /></Field>
        </div>}
    </Modal>}
  </section>;
}

function Security({ data, reload }: { data: any; reload: () => void }) {
  const { me } = useApp();
  const s = data.settings;
  const { save } = useSave(reload);
  const { run } = useAction();
  const [ip, setIp] = useState('');
  const [totp, setTotp] = useState<any>(null);
  const [code, setCode] = useState('');
  const [pwd, setPwd] = useState({ current: '', next: '' });
  const meRow = data.users.find((u: any) => u.id === data.me);
  return <section id="security" className="card">
    <div className="ch"><span className="ct">Security</span></div>
    <div className="cb2" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="callout ok"><Icon n="shield" c="lg" /><div><b>Provider keys are encrypted at rest.</b><div className="t2">AES-256-GCM with the master key from the server's MASTER_KEY environment variable. Plain keys are never shown after saving, never logged, and never returned by the API.</div></div></div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><Switch on={s.require_2fa} disabled={me?.role !== 'owner'} label="Require 2FA" onChange={(v) => save({ require_2fa: v })} /><div><div className="fg">Require two-factor for all Owners and Admins</div><div className="t3" style={{ fontSize: 12 }}>Members without 2FA see a prompt to set it up.</div></div></div>
      <div className="hr" />
      <div className="sec">Your two-factor authentication</div>
      {meRow?.totp_enabled ? <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}><St tone="ok" icon="shield">Enabled</St>
        <div className="inp mono" style={{ width: 140 }}><input placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value)} /></div>
        <button className="btn sm" onClick={async () => { if (await run(() => api('/api/admin/auth/2fa/disable', { body: { code } }), 'Two-factor disabled')) { setCode(''); reload(); } }}>Disable</button></div>
        : !totp ? <div><button className="btn" onClick={async () => setTotp(await run(() => api('/api/admin/auth/2fa/setup', { body: {} })))}><Icon n="shield" />Set up authenticator app</button></div>
        : <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 520 }}>
          <span className="t2">Add this secret to your authenticator app (Google Authenticator, 1Password, Authy…), or open the otpauth link on your phone. Then enter the current code.</span>
          <Secret value={totp.secret} />
          <a href={totp.otpauth} className="mono" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{totp.otpauth}</a>
          <div style={{ display: 'flex', gap: 8 }}><div className="inp mono" style={{ width: 140 }}><input inputMode="numeric" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <button className="btn pri" onClick={async () => { if (await run(() => api('/api/admin/auth/2fa/enable', { body: { code } }), 'Two-factor enabled')) { setTotp(null); setCode(''); reload(); } }}>Verify and enable</button></div>
        </div>}
      <div className="hr" />
      <div className="sec">Change your password</div>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
        <Field label="Current" style={{ flex: 1 }}><Input type="password" value={pwd.current} onChange={(v) => setPwd({ ...pwd, current: v })} autoComplete="current-password" /></Field>
        <Field label="New (10+ characters)" style={{ flex: 1 }}><Input type="password" value={pwd.next} onChange={(v) => setPwd({ ...pwd, next: v })} autoComplete="new-password" /></Field>
        <button className="btn" disabled={!pwd.current || pwd.next.length < 10} onClick={async () => { if (await run(() => api('/api/admin/auth/password', { body: pwd }), 'Password changed. Other sessions were signed out.')) setPwd({ current: '', next: '' }); }}>Change</button>
      </div>
      <div className="hr" />
      <Field label="IP allowlist" hint="Dashboard sign-in only; empty = any IP. API traffic is controlled per client. Add your own IP first or you will lock yourself out. Owners only.">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {s.ip_allowlist.map((e: string) => <span key={e} className="tag m">{e} <button className="linkbtn" aria-label={`Remove ${e}`} disabled={me?.role !== 'owner'} onClick={() => save({ ip_allowlist: s.ip_allowlist.filter((x: string) => x !== e) })}>×</button></span>)}
          <div className="inp mono" style={{ width: 200, height: 28 }}><input placeholder="203.0.113.0/24" aria-label="IP or range" disabled={me?.role !== 'owner'} value={ip} onChange={(e) => setIp(e.target.value.trim())} /></div>
          <button className="btn sm" disabled={!ip} onClick={() => { void save({ ip_allowlist: [...s.ip_allowlist, ip] }); setIp(''); }}><Icon n="plus" />Add range</button>
        </div>
      </Field>
      <div className="hr" />
      <div className="sec">Your active sessions</div>
      {data.sessions.map((x: any) => <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 12 }}><span className="t3"><Icon n="terminal" /></span>
        <div style={{ flex: 1, minWidth: 0 }}><div className="fg" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.user_agent || 'Unknown browser'}</div><div className="t3" style={{ fontSize: 12 }}>{x.ip} · active {ago(x.last_seen)}</div></div>
        {x.current ? <St tone="ok" icon="okCircle">This session</St> : <button className="btn sm" onClick={async () => { await run(() => api(`/api/admin/sessions/${x.id}`, { method: 'DELETE' }), 'Session signed out'); reload(); }}>Sign out</button>}
      </div>)}
    </div>
  </section>;
}

function Audit() {
  const [rows, setRows] = useState<any[]>([]);
  const [more, setMore] = useState(true);
  const load = async (before?: string) => { const r = await api(`/api/admin/audit?limit=20${before ? `&before=${encodeURIComponent(before)}` : ''}`); setRows((x) => (before ? [...x, ...r] : r)); setMore(r.length === 20); };
  useEffect(() => { void load(); }, []);
  return <section id="audit" className="card">
    <div className="ch"><span className="ct">Audit log</span><span className="cs">who added, removed or rotated what</span></div>
    <div className="tw"><table className="tbl dense"><thead><tr><th style={{ width: '18%' }}>Time</th><th style={{ width: '24%' }}>Who</th><th>Action</th><th style={{ width: '22%' }}>Target</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.id}><td className="n t2">{fmtDateTime(r.at)}</td><td>{r.actor}</td><td>{r.action}</td><td className="mono">{r.target}</td></tr>)}</tbody></table></div>
    {more && rows.length > 0 && <div className="tfoot"><span className="r"><button className="btn sm" onClick={() => load(rows[rows.length - 1].at)}>Older</button></span></div>}
  </section>;
}

function Retention({ s, reload }: { s: any; reload: () => void }) {
  const { save } = useSave(reload);
  return <section id="retention" className="card"><div className="ch"><span className="ct">Data retention</span><span className="cs">privacy by default</span></div>
    <div className="cb2" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Field label="Request log retention" hint="Usage events (metadata) older than this are deleted hourly. Analytics cover at most this window.">
        <Select mono label="Retention" value={s.retention_days} onChange={(v) => save({ retention_days: Number(v) })} options={[7, 14, 30, 60, 90, 180, 365].map((d) => ({ v: d, l: `${d} days` }))} />
      </Field>
      <div className="callout cool"><Icon n="lock" c="lg" /><span>Relay stores <b>metadata only</b>: who called, which key, attempts, latency, tokens and cost. Prompts and responses are never stored.</span></div>
    </div></section>;
}

function Billing({ s, reload }: { s: any; reload: () => void }) {
  const { save } = useSave(reload);
  const [m, setM] = useState(String(s.default_markup_pct));
  return <section id="billing" className="card"><div className="ch"><span className="ct">Default pricing and billing</span></div>
    <div className="cb2" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="row" style={{ gap: 12, alignItems: 'flex-end' }}>
        <Field label="Default markup" style={{ flex: 1 }}><Input mono value={m} onChange={setM} unit="%" /></Field>
        <button className="btn" disabled={m === String(s.default_markup_pct)} onClick={() => save({ default_markup_pct: Number(m) })}>Save</button>
      </div>
      <p className="t3" style={{ fontSize: 12 }}>Model prices sync from the provider catalog (Routing & Models › Model catalog) and can be overridden per model. A client's own markup overrides this default. Free models cost $0; their equivalent value uses the paid twin's price.</p>
    </div></section>;
}

function Workspace({ s, reload }: { s: any; reload: () => void }) {
  const { save } = useSave(reload);
  const [f, setF] = useState({ workspace_name: s.workspace_name, public_base_url: s.public_base_url });
  return <section id="workspace" className="card"><div className="ch"><span className="ct">Workspace and API</span></div>
    <div className="cb2" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="row" style={{ gap: 12 }}>
        <Field label="Workspace name" style={{ flex: 1 }}><Input value={f.workspace_name} onChange={(v) => setF({ ...f, workspace_name: v })} /></Field>
        <Field label="Public API base URL" style={{ flex: 1 }} hint={`Shown in quickstart snippets. Empty = ${location.origin}`}><Input mono value={f.public_base_url} onChange={(v) => setF({ ...f, public_base_url: v.replace(/\/$/, '') })} placeholder="https://api.example.com" /></Field>
      </div>
      <div><button className="btn pri" onClick={() => save(f)}>Save</button></div>
      <div className="code" style={{ whiteSpace: 'pre-wrap' }}>{`POST ${f.public_base_url || location.origin}/v1/chat/completions   OpenAI-compatible chat (stream or not)\nGET  ${f.public_base_url || location.origin}/v1/models             virtual models this key may use\nGET  ${f.public_base_url || location.origin}/v1/usage              this month's token usage and quota`}</div>
    </div></section>;
}

function Danger({ s, reload }: { s: any; reload: () => void }) {
  const { me, refreshStatus } = useApp();
  const { run } = useAction();
  const owner = me?.role === 'owner';
  return <section id="danger" className="card" style={{ borderColor: 'var(--down-ln)' }}>
    <div className="ch" style={{ borderBottomColor: 'var(--down-ln)' }}><span className="ct" style={{ color: 'var(--down)' }}>Danger zone</span>{!owner && <span className="cs">Owner only</span>}</div>
    <div className="cb2" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}><div style={{ flex: 1 }}><div className="fg" style={{ fontWeight: 500 }}>{s.traffic_paused ? 'Resume traffic' : 'Pause all traffic'}</div><div className="t3" style={{ fontSize: 12 }}>While paused, Relay returns 503 to every client. Use during an incident.</div></div>
        <button className={`btn ${s.traffic_paused ? 'pri' : 'dng'}`} disabled={!owner} onClick={async () => { if (s.traffic_paused || confirm('Pause ALL client traffic?')) { await run(() => api('/api/admin/danger/pause', { body: { paused: !s.traffic_paused } }), s.traffic_paused ? 'Traffic resumed' : 'Traffic paused'); reload(); refreshStatus(); } }}>{s.traffic_paused ? 'Resume traffic' : 'Pause traffic'}</button></div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}><div style={{ flex: 1 }}><div className="fg" style={{ fontWeight: 500 }}>Revoke all client API keys</div><div className="t3" style={{ fontSize: 12 }}>Every client key stops working immediately.</div></div>
        <button className="btn dng" disabled={!owner} onClick={async () => { const c = prompt('Type REVOKE to revoke every client API key'); if (c) await run(() => api('/api/admin/danger/revoke-client-keys', { body: { confirm: c } }), 'All client keys revoked'); }}>Revoke all</button></div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}><div style={{ flex: 1 }}><div className="fg" style={{ fontWeight: 500 }}>Reset live key state</div><div className="t3" style={{ fontSize: 12 }}>Clears every cooldown in Redis; keys are reseeded from the database on the next health tick.</div></div>
        <button className="btn dng" disabled={!owner} onClick={async () => { if (confirm('Reset all live key state?')) await run(() => api('/api/admin/danger/reset-key-state', { body: {} }), 'Key state reset'); }}>Reset</button></div>
    </div>
  </section>;
}
