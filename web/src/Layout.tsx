import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Logo, Icon, useApp, api, initials, type RangeKey } from './lib';

const NAV = [
  { to: '/', icon: 'overview', label: 'Overview' },
  { to: '/keys', icon: 'key', label: 'Provider Keys' },
  { to: '/routing', icon: 'routing', label: 'Routing & Models' },
  { to: '/clients', icon: 'clients', label: 'Clients' },
  { to: '/usage', icon: 'usage', label: 'Usage & Analytics' },
  { to: '/logs', icon: 'logs', label: 'Request Logs' },
  { to: '/alerts', icon: 'bell', label: 'Alerts', badge: true },
  { to: '/health', icon: 'health', label: 'Health Monitor' },
  { to: '/playground', icon: 'terminal', label: 'Playground' },
  { to: '/settings', icon: 'settings', label: 'Settings' },
];

export function Layout({ children }: { children: ReactNode }) {
  const app = useApp();
  const s = app.status;
  const [navOpen, setNavOpen] = useState(false);
  const [pal, setPal] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPal(true); } };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, []);

  const pool = s?.pool ?? { total: 0, healthy: 0, down: 0, providers: 0 };
  const pct = pool.total ? (pool.healthy / pool.total) * 100 : 0;
  const poolTone = !pool.total ? 'off' : pct >= 70 ? 'ok' : pct >= 30 ? 'warn' : 'down';
  const open = s?.alerts?.open ?? 0;

  let pill = { tone: 'ok', icon: 'okCircle', text: 'All systems operational' };
  if (s?.paused) pill = { tone: 'down', icon: 'pause', text: 'Traffic paused' };
  else if (s && !s.monitorAlive) pill = { tone: 'warn', icon: 'warn', text: 'Health monitor offline' };
  else if (!pool.total) pill = { tone: 'off', icon: 'info', text: 'No keys yet' };
  else if (pool.healthy === 0) pill = { tone: 'down', icon: 'crit', text: 'Outage · no healthy keys' };
  else if (pool.healthy < pool.total) pill = { tone: 'warn', icon: 'warn', text: `Degraded · ${pool.total - pool.healthy} of ${pool.total} keys out` };

  return (
    <div className={`rl ${app.theme}${navOpen ? ' nav-open' : ''}`}>
      {s?.paused && <div className="banner"><Icon n="pause" />All client traffic is paused. Relay returns 503 to every request.<span className="sp" /><button className="bb" onClick={() => nav('/settings#danger')}>Resume in Settings</button></div>}
      <aside className="side" onClick={() => setNavOpen(false)}>
        <div className="brand"><span className="mk"><Logo /></span>Relay</div>
        <div className="ws"><span className="av" style={{ borderRadius: 6, width: 24, height: 24 }}>{initials(s?.workspace ?? 'R')}</span><span style={{ minWidth: 0 }}><span className="fg" style={{ fontWeight: 500 }}>{s?.workspace ?? 'Relay'}</span><small>production</small></span></div>
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => `nav${isActive ? ' on' : ''}`}>
            <Icon n={n.icon} /><span>{n.label}</span>{n.badge && open > 0 && <span className="cnt tick" key={open}>{open}</span>}
          </NavLink>
        ))}
        <div className="nsp" />
        <div className="poolbox">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className={`dot ${poolTone}`} /><span className="fg" style={{ fontWeight: 500 }}>Live pool</span><span className="n t2" style={{ marginLeft: 'auto' }}>{pool.healthy}/{pool.total}</span></div>
          <div className={`bar ${poolTone === 'warn' ? 'w' : poolTone === 'down' ? 'd' : poolTone === 'off' ? 'n' : ''}`} style={{ width: '100%' }}><i style={{ width: `${pct}%` }} /></div>
          <span className="t3">{pool.total ? `${pool.providers} provider${pool.providers === 1 ? '' : 's'} · ${pool.total} keys` : 'Add a key to begin'}</span>
        </div>
        <div className="t3" style={{ padding: '10px 8px 2px', fontSize: 11 }}>relay v1.0</div>
      </aside>
      <div className="main">
        <header className="top">
          <button className="ibtn menu-btn" aria-label="Open menu" onClick={() => setNavOpen(true)}><Icon n="more" /></button>
          <button className="search" aria-label="Open command palette" style={{ cursor: 'text', textAlign: 'left' }} onClick={() => setPal(true)}>
            <Icon n="search" /><span className="stx" style={{ flex: 1, fontSize: 13 }}>Search keys, clients, request IDs…</span><span className="kbd">⌘K</span>
          </button>
          <div className="tsp" />
          <RangePicker />
          <div className="live"><button className={`sw${app.live ? ' on' : ''}`} aria-label="Auto-refresh" aria-pressed={app.live} onClick={() => app.setLive(!app.live)} /><span>{app.live ? 'Live · 10s' : 'Paused'}</span></div>
          <span className="sep" />
          <span className={`st ${pill.tone}`} title={pill.text}><Icon n={pill.icon} /><span className="ptx">{pill.text}</span></span>
          <button className="ibtn" aria-label={`Alerts, ${open} open`} onClick={() => nav('/alerts')}><Icon n="bell" />{open > 0 && <span className="bdg" key={open}>{open}</span>}</button>
          <button className="ibtn b" aria-label="Toggle theme" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); app.setTheme(app.theme === 'dark' ? 'light' : 'dark', { x: b.left + b.width / 2, y: b.top + b.height / 2 }); }}><Icon n={app.theme === 'dark' ? 'sun' : 'moon'} /></button>
          <UserMenu />
        </header>
        {app.me?.mustEnroll2fa && <div className="callout warn" style={{ margin: '16px 24px 0' }}><Icon n="shield" c="lg" /><span>Your workspace requires two-factor authentication. <a href="/settings#security">Set it up in Settings</a>.</span></div>}
        <div className="page" key={loc.pathname}>{children}</div>
      </div>
      {pal && <Palette onClose={() => setPal(false)} />}
    </div>
  );
}

function RangePicker() {
  const app = useApp();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(app.custom.from);
  const [to, setTo] = useState(app.custom.to);
  const opts: RangeKey[] = ['15m', '1h', '24h', '7d', '30d'];
  return (
    <div style={{ position: 'relative' }}>
      <div className="seg" role="group" aria-label="Time range">
        {opts.map((o) => <button key={o} className={app.range === o ? 'on' : ''} onClick={() => app.setRange(o)}>{o}</button>)}
        <button className={`txt${app.range === 'custom' ? ' on' : ''}`} style={{ fontFamily: 'inherit' }} onClick={() => setOpen(!open)}>Custom</button>
      </div>
      {open && (
        <div className="tip" style={{ top: 'calc(100% + 6px)', right: 0, width: 280, display: 'flex' }}>
          <label className="t3">From</label><input type="datetime-local" className="inp" value={from} onChange={(e) => setFrom(e.target.value)} />
          <label className="t3">To</label><input type="datetime-local" className="inp" value={to} onChange={(e) => setTo(e.target.value)} />
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button className="btn sm pri" disabled={!from || !to || from >= to} onClick={() => { app.setCustom({ from, to }); app.setRange('custom'); setOpen(false); }}>Apply</button>
            <button className="btn sm ghost" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const { me } = useApp();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  return (
    <div style={{ position: 'relative' }}>
      <button className="av" title={me?.email} onClick={() => setOpen(!open)} style={{ border: 0 }}>{initials(me?.name ?? '?')}</button>
      {open && (
        <div className="tip" style={{ top: 'calc(100% + 6px)', right: 0, display: 'flex' }} onMouseLeave={() => setOpen(false)}>
          <span className="fg" style={{ fontWeight: 500 }}>{me?.name}</span>
          <span className="t3">{me?.email} · {me?.role}</span>
          <div className="hr" />
          <button className="btn sm ghost" style={{ justifyContent: 'flex-start' }} onClick={() => { setOpen(false); nav('/settings#security'); }}><Icon n="shield" />Security</button>
          <button className="btn sm ghost" style={{ justifyContent: 'flex-start' }} onClick={async () => { await api('/api/admin/auth/logout', { body: {} }); location.href = '/'; }}><Icon n="arrow" />Sign out</button>
        </div>
      )}
    </div>
  );
}

function Palette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<any>({ keys: [], clients: [], requests: [] });
  const [sel, setSel] = useState(0);
  const nav = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  useEffect(() => {
    if (!q.trim()) { setRes({ keys: [], clients: [], requests: [] }); return; }
    const t = setTimeout(() => api(`/api/admin/search?q=${encodeURIComponent(q.trim())}`).then(setRes).catch(() => {}), 150);
    return () => clearTimeout(t);
  }, [q]);
  const pages = NAV.filter((n) => !q || n.label.toLowerCase().includes(q.toLowerCase())).map((n) => ({ group: 'Pages', icon: n.icon, label: n.label, to: n.to }));
  const items = [
    ...res.requests.map((r: any) => ({ group: 'Requests', icon: 'logs', label: r.request_id, to: `/logs?id=${r.request_id}` })),
    ...res.keys.map((k: any) => ({ group: 'Keys', icon: 'key', label: k.label, to: `/keys/${k.id}` })),
    ...res.clients.map((c: any) => ({ group: 'Clients', icon: 'clients', label: c.name, to: `/clients/${c.id}` })),
    ...pages,
  ];
  const go = (i: any) => { if (i) { nav(i.to); onClose(); } };
  const groups = [...new Set(items.map((i) => i.group))];
  return <>
    <div className="scrim" onClick={onClose} />
    <div className="pal" role="dialog" aria-label="Search">
      <div className="pi"><Icon n="search" c="lg" /><input ref={ref} value={q} placeholder="Search keys, clients, request IDs…" onChange={(e) => { setQ(e.target.value); setSel(0); }}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); if (e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, items.length - 1)); if (e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0)); if (e.key === 'Enter') go(items[sel]); }} /><span className="kbd">esc</span></div>
      {groups.map((g) => <div className="pg" key={g}><small>{g}</small>{items.map((i, k) => i.group === g && (
        <div key={k} className={`po clickable${k === sel ? ' on' : ''}`} onMouseEnter={() => setSel(k)} onClick={() => go(i)}><Icon n={i.icon} /><span className={i.group === 'Requests' ? 'mono' : ''}>{i.label}</span><span className="r t3"><Icon n="arrow" c="sm" /></span></div>
      ))}</div>)}
      {!items.length && <div className="pg"><small>No matches</small></div>}
    </div>
  </>;
}
