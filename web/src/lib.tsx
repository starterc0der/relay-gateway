// Shared UI plumbing: API client, app context, polling hook, formatters,
// status mapping, charts and overlays. Markup follows the Relay design system.
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ICONS } from './icons';
import { parseMd, inline, type Inline } from './markdown';
import { csvCell } from './csv';

// ---------- API ----------
export class ApiError extends Error { status: number; code?: string; constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code; } }

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const text = await res.text();
  let data: any = null;
  // a sleeping or restarting backend can answer with an HTML page instead of JSON
  try { data = text ? JSON.parse(text) : null; } catch { throw new ApiError(res.status, `The server isn't ready (HTTP ${res.status}). It may be waking up: wait a minute and try again.`); }
  if (!res.ok) {
    if (res.status === 401 && path.startsWith('/api/admin/') && !path.startsWith('/api/admin/auth/')) window.dispatchEvent(new Event('relay:unauth'));
    throw new ApiError(res.status, data?.message ?? data?.error ?? `HTTP ${res.status}`, data?.error);
  }
  return data as T;
}

// ---------- app context ----------
export type RangeKey = '15m' | '1h' | '24h' | '7d' | '30d' | 'custom';
export interface AppState {
  range: RangeKey; setRange: (r: RangeKey) => void;
  custom: { from: string; to: string }; setCustom: (c: { from: string; to: string }) => void;
  live: boolean; setLive: (b: boolean) => void;
  theme: 'dark' | 'light'; setTheme: (t: 'dark' | 'light', from?: { x: number; y: number }) => void;
  status: any; refreshStatus: () => void;
  me: any;
  toast: (title: string, text?: string, kind?: 'ok' | 'down' | 'warn') => void;
}
export const AppCtx = createContext<AppState>(null as any);
export const useApp = () => useContext(AppCtx);

export function rangeQuery(app: Pick<AppState, 'range' | 'custom'>) {
  if (app.range === 'custom' && app.custom.from && app.custom.to)
    return `from=${encodeURIComponent(new Date(app.custom.from).toISOString())}&to=${encodeURIComponent(new Date(app.custom.to).toISOString())}`;
  return `range=${app.range === 'custom' ? '24h' : app.range}`;
}
export const RANGE_LABEL: Record<string, string> = { '15m': 'last 15 min', '1h': 'last hour', '24h': '24h', '7d': '7 days', '30d': '30 days', custom: 'custom range' };

/** GET with auto-refresh every 10 s while Live is on. `path` null = skip. */
export function useApi<T = any>(path: string | null, opts: { poll?: boolean } = {}) {
  const { live } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try {
      const d = await api<T>(path);
      if (n === seq.current) { setData(d); setError(null); }
    } catch (e: any) { if (n === seq.current) setError(e.message); }
    finally { if (n === seq.current) setLoading(false); }
  }, [path]);
  useEffect(() => { setLoading(true); void load(); }, [load]);
  useEffect(() => {
    if (!live || opts.poll === false || !path) return;
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [live, load, opts.poll, path]);
  return { data, error, loading, reload: load, setData };
}

/** Run an action with toast feedback. */
export function useAction() {
  const { toast, refreshStatus } = useApp();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
    setBusy(true);
    try { const r = await fn(); if (ok) toast(ok); refreshStatus(); return r; }
    catch (e: any) { toast('Something went wrong', e.message, 'down'); return undefined; }
    finally { setBusy(false); }
  }, [toast, refreshStatus]);
  return { run, busy };
}

// ---------- formatting ----------
export const fmtInt = (n: number | null | undefined) => (n == null ? '—' : Math.round(n).toLocaleString('en-US'));
export function fmtNum(n: number | null | undefined) {
  if (n == null) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (a >= 1e4) return (n / 1e3).toFixed(1) + 'k';
  return Math.round(n).toLocaleString('en-US');
}
/** Dollars: 2 decimals normally; sub-cent amounts keep 2 significant digits so free-model value stays visible. */
export function fmtUsd(n: number | null | undefined, _small = false) {
  if (n == null) return '—';
  if (n !== 0 && Math.abs(n) < 0.01) return '$' + Number(n.toPrecision(2)).toString();
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export const fmtMs = (ms: number | null | undefined) => (ms == null ? '—' : ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : Math.round(ms) + 'ms');
export const fmtPct = (x: number | null | undefined, digits = 1) => (x == null || isNaN(x) ? '—' : (x * 100).toFixed(digits) + '%');
export function ago(t: string | number | Date | null | undefined) {
  if (!t) return 'never';
  const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export const fmtTime = (t: string | number | Date) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtDateTime = (t: string | number | Date) => new Date(t).toLocaleString('en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fmtDate = (t: string | number | Date) => new Date(t).toLocaleDateString('en-GB', { year: 'numeric', month: 'short', day: 'numeric' });
export function countdown(until: number | null) {
  if (!until) return '';
  const s = Math.max(0, Math.round((until - Date.now()) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}:${String(sec).padStart(2, '0')}`;
}
export function delta(cur: number | null | undefined, prev: number | null | undefined) {
  if (cur == null || prev == null || prev === 0) return null;
  return (cur - prev) / prev;
}
export const initials = (s: string) => s.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

/** Re-render every second (countdowns). */
export function useTick(ms = 1000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((x) => x + 1), ms); return () => clearInterval(t); }, [ms]);
}

// ---------- status mapping ----------
export interface StateView { tone: 'ok' | 'warn' | 'cool' | 'down' | 'off'; label: string; icon: string; circuit: string; circuitTone: string }
export function stateView(state: string, reason?: string | null): StateView {
  switch (state) {
    case 'cooling': return { tone: 'cool', label: reason === 'rate_limited' ? 'Rate-limited' : 'Cooling down', icon: 'timer', circuit: 'Open', circuitTone: 'down' };
    case 'probing': return { tone: 'warn', label: 'Probing', icon: 'refresh', circuit: 'Half-open', circuitTone: 'warn' };
    case 'exhausted': return { tone: 'warn', label: 'Daily limit reached', icon: 'timer', circuit: 'Open', circuitTone: 'warn' };
    case 'removed': return { tone: 'down', label: reason === 'no_credits' ? 'No credits' : 'Invalid / revoked', icon: reason === 'no_credits' ? 'wallet' : 'crit', circuit: 'Open', circuitTone: 'down' };
    case 'paused': return { tone: 'off', label: 'Paused', icon: 'pause', circuit: 'Off', circuitTone: 'off' };
    default: return { tone: 'ok', label: 'Healthy', icon: 'okCircle', circuit: 'Closed', circuitTone: 'ok' };
  }
}
export const PROVIDER_COLOR = (p: string) => `var(--p${(Math.abs([...p].reduce((h, c) => h * 31 + c.charCodeAt(0), 7)) % 5) + 1})`;
export const PROVIDER_NAME: Record<string, string> = { openrouter: 'OpenRouter', groq: 'Groq', nvidia: 'NVIDIA', openai: 'OpenAI', anthropic: 'Anthropic' };
export const ERROR_LABEL: Record<string, { label: string; icon: string }> = {
  rate_limit: { label: '429 rate limited', icon: 'timer' },
  daily_exhausted: { label: 'Free daily limit', icon: 'timer' },
  provider: { label: '5xx / timeout', icon: 'cloudOff' },
  upstream: { label: 'Model host unavailable', icon: 'cloudOff' },
  auth: { label: 'Auth failed', icon: 'lock' },
  credits: { label: 'Insufficient credits', icon: 'wallet' },
  model: { label: 'Model unavailable', icon: 'ban' },
  client: { label: 'Client request error', icon: 'info' },
  route_exhausted: { label: 'Route exhausted', icon: 'crit' },
  guardrail: { label: 'Blocked by guardrail', icon: 'shield' },
};
export const SEV: Record<string, { cls: string; icon: string; label: string }> = {
  critical: { cls: 'crit', icon: 'crit', label: 'Critical' },
  warning: { cls: 'warn', icon: 'warn', label: 'Warning' },
  info: { cls: 'info', icon: 'info', label: 'Info' },
};

// ---------- small components ----------
/** Relay logo mark from the brand board: a route forking into an active (solid) and standby (dotted) path. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" role="img" aria-label="Relay logo mark" style={{ display: 'block', flex: 'none' }}>
      <rect width="64" height="64" rx="16" fill="#ff5a1f" />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 32H25C33 32 33 20 41 20H44" stroke="#121417" strokeWidth="5" />
        <path className="standby" d="M25 32C33 32 33 44 41 44H44" stroke="#121417" strokeWidth="5" strokeDasharray="0.1 9.5" />
        <circle cx="16" cy="32" r="5" fill="#121417" stroke="none" />
        <circle cx="50" cy="20" r="5.5" fill="#121417" stroke="none" />
        <circle cx="50" cy="44" r="4.2" stroke="#121417" strokeWidth="3.2" />
      </g>
    </svg>
  );
}

export function Icon({ n, c = '', title }: { n: string; c?: string; title?: string }) {
  return <svg className={`ic ${c}`} viewBox="0 0 24 24" aria-hidden={title ? undefined : true} role={title ? 'img' : undefined} dangerouslySetInnerHTML={{ __html: (title ? `<title>${title}</title>` : '') + (ICONS[n] ?? '') }} />;
}
export function St({ tone, icon, children, sq }: { tone: string; icon?: string; children: ReactNode; sq?: boolean }) {
  return <span className={`st ${tone}${sq ? ' sq' : ''}`}>{icon && <Icon n={icon} />}{children}</span>;
}
export function KeyState({ state, reason }: { state: string; reason?: string | null }) {
  const v = stateView(state, reason);
  return <St tone={v.tone} icon={v.icon}>{v.label}</St>;
}
export function Card({ title, sub, right, children, body = true, style, className = '' }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; body?: boolean; style?: React.CSSProperties; className?: string }) {
  return (
    <section className={`card ${className}`} style={style}>
      {title !== undefined && <div className="ch"><span className="ct">{title}</span>{sub && <span className="cs">{sub}</span>}{right && <div className="r">{right}</div>}</div>}
      {body ? <div className="cb2" style={{ flex: 1, minWidth: 0 }}>{children}</div> : <div style={{ flex: 1, minWidth: 0 }}>{children}</div>}
    </section>
  );
}
export function PageHead({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return <div className="ph"><div><h1>{title}</h1>{sub && <p className="sub">{sub}</p>}</div><div className="acts">{children}</div></div>;
}
export function Empty({ icon = 'info', title, text, children }: { icon?: string; title: string; text?: ReactNode; children?: ReactNode }) {
  return <div className="empty"><span className="eic"><Icon n={icon} c="xl" /></span><h3>{title}</h3>{text && <span>{text}</span>}{children}</div>;
}
export function Delta({ d, good = 'up', label }: { d: number | null; good?: 'up' | 'down' | 'neu'; label?: string }) {
  if (d == null) return <span className="sub2">{label ?? 'no previous data'}</span>;
  const up = d >= 0;
  const cls = good === 'neu' ? 'neu' : (up === (good === 'up') ? 'good' : 'bad');
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}><span className={`dl ${cls}`}><Icon n={up ? 'up' : 'down'} />{Math.abs(d * 100).toFixed(1)}%</span><span className="sub2">{label ?? 'vs previous period'}</span></div>;
}
export function Kpi({ label, icon, value, small, foot, spark, color, tone = '' }: { label: string; icon: string; value: ReactNode; small?: ReactNode; foot?: ReactNode; spark?: (number | null)[]; color?: string; tone?: string }) {
  return (
    <div className={`card kpi ${tone}`}>
      <div className="l"><Icon n={icon} />{label}</div>
      <div className="v"><span className="tick" key={typeof value === 'object' ? undefined : String(value)}>{value}</span>{small != null && <small> {small}</small>}</div>
      <div className="f">{foot}{spark && <Spark data={spark} color={color} />}</div>
    </div>
  );
}
export function Bar({ pct, tone = '' }: { pct: number; tone?: string }) {
  return <div className={`bar ${tone}`} style={{ width: '100%' }}><i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /></div>;
}
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button className={`sw${on ? ' on' : ''}`} aria-label={label} aria-pressed={on} disabled={disabled} onClick={() => onChange(!on)} style={disabled ? { opacity: 0.5 } : undefined} />;
}
export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: { v: T; l: string }[]; onChange: (v: T) => void; label: string }) {
  return <div className="seg txt" role="group" aria-label={label}>{options.map((o) => <button key={o.v} className={o.v === value ? 'on' : ''} onClick={() => onChange(o.v)} style={{ fontFamily: 'inherit' }}>{o.l}</button>)}</div>;
}
export function Field({ label, hint, children, style }: { label: string; hint?: ReactNode; children: ReactNode; style?: React.CSSProperties }) {
  return <div className="fld" style={style}><label>{label}</label>{children}{hint && <span className="hint">{hint}</span>}</div>;
}
export function Input({ value, onChange, unit, mono, icon, type, ...rest }: { value: any; onChange: (v: string) => void; unit?: string; mono?: boolean; icon?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [show, setShow] = useState(false);
  const pw = type === 'password';
  return <div className={`inp${mono ? ' mono' : ''}`}>{icon && <Icon n={icon} />}<input type={pw && show ? 'text' : type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} {...rest} />{unit && <span className="u">{unit}</span>}
    {pw && <button type="button" className="eye" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} title={show ? 'Hide password' : 'Show password'}><Icon n={show ? 'eyeOff' : 'eye'} /></button>}</div>;
}
// Custom dropdown (select-only combobox): keyboard Up/Down/Home/End/Enter/Space/Esc, type a letter to jump, click outside closes.
// The list is portalled to the theme root so drawers and scrolling tables can't clip it.
export function Select({ value, onChange, options, mono, label }: { value: any; onChange: (v: string) => void; options: { v: any; l: string }[]; mono?: boolean; label: string }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number }>({ left: 0, width: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useRef(`sel-${Math.random().toString(36).slice(2, 8)}`).current;
  const cur = options.findIndex((o) => String(o.v) === String(value ?? ''));
  const place = () => {
    const r = btn.current?.getBoundingClientRect(); if (!r) return;
    const below = innerHeight - r.bottom, h = Math.min(280, options.length * 34 + 10);
    setPos(below < h && r.top > below ? { left: r.left, width: r.width, bottom: innerHeight - r.top + 4 } : { left: r.left, width: r.width, top: r.bottom + 4 });
  };
  const show = (i = Math.max(0, cur)) => { place(); setActive(i); setOpen(true); };
  const pick = (i: number) => { setOpen(false); btn.current?.focus(); if (options[i] && i !== cur) onChange(String(options[i].v)); };
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => { if (!btn.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', out); addEventListener('scroll', place, true); addEventListener('resize', place);
    return () => { document.removeEventListener('mousedown', out); removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [open]);
  useEffect(() => { if (open) list.current?.children[active]?.scrollIntoView({ block: 'nearest' }); }, [open, active]);
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key, last = options.length - 1;
    if (!open) { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(k)) { e.preventDefault(); show(); } return; }
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); } // don't also close the drawer behind
    else if (k === 'ArrowDown') { e.preventDefault(); setActive(Math.min(last, active + 1)); }
    else if (k === 'ArrowUp') { e.preventDefault(); setActive(Math.max(0, active - 1)); }
    else if (k === 'Home' || k === 'End') { e.preventDefault(); setActive(k === 'Home' ? 0 : last); }
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); pick(active); }
    else if (k === 'Tab') setOpen(false);
    else if (k.length === 1) { const n = options.length; for (let j = 1; j <= n; j++) { const i = (active + j) % n; if (options[i].l.toLowerCase().startsWith(k.toLowerCase())) { setActive(i); break; } } }
  };
  const root = btn.current?.closest('.rl') ?? document.body;
  return <>
    <button ref={btn} type="button" className={`inp sel${mono ? ' mono' : ''}${open ? ' open' : ''}`} role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={id}
      aria-activedescendant={open ? `${id}-${active}` : undefined} onClick={() => (open ? setOpen(false) : show())} onKeyDown={onKey}>
      <span className="sel-v">{options[cur]?.l ?? ''}</span><Icon n="chevDown" c="sm" />
    </button>
    {open && createPortal(<ul ref={list} id={id} role="listbox" aria-label={label} className="sel-list" style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.width }}>
      {options.map((o, i) => <li key={String(o.v)} id={`${id}-${i}`} role="option" aria-selected={i === cur} className={`${i === active ? 'act' : ''}${mono ? ' mono' : ''}`}
        onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
        <span>{o.l}</span>{i === cur && <Icon n="check" c="sm" />}</li>)}
    </ul>, root)}
  </>;
}
export function Secret({ value, onCopy }: { value: string; onCopy?: () => void }) {
  return <div className="secret"><span className="v">{value}</span><CopyBtn text={value} onCopy={onCopy} /></div>;
}
export function CopyBtn({ text, label = 'Copy', onCopy }: { text: string; label?: string; onCopy?: () => void }) {
  const [done, setDone] = useState(false);
  return <button className="btn sm" onClick={() => { void navigator.clipboard?.writeText(text); setDone(true); onCopy?.(); setTimeout(() => setDone(false), 1500); }}>
    <span className="tick" key={String(done)} style={{ display: 'inline-flex' }}><Icon n={done ? 'check' : 'copy'} c={done ? 'tok' : ''} /></span>{done ? 'Copied' : label}</button>;
}

export function Modal({ title, icon, tone = 'warn', children, footer, onClose }: { title: string; icon?: string; tone?: string; children: ReactNode; footer: ReactNode; onClose: () => void }) {
  useEsc(onClose);
  return <>
    <div className="scrim" onClick={onClose} />
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="mh">{icon && <span className={`mi ${tone}`}><Icon n={icon} c="lg" /></span>}<div style={{ flex: 1 }}><h3 style={{ fontSize: 16, fontWeight: 600 }}>{title}</h3></div></div>
      <div className="mb">{children}</div>
      <div className="mf">{footer}</div>
    </div>
  </>;
}
export function Drawer({ title, sub, children, footer, onClose, wide }: { title: ReactNode; sub?: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean }) {
  useEsc(onClose);
  return <>
    <div className="scrim" onClick={onClose} />
    <aside className={`drawer${wide ? ' w6' : ''}`} role="dialog" aria-modal="true">
      <div className="dh"><div style={{ flex: 1, minWidth: 0 }}><h2>{title}</h2>{sub && <div className="t3" style={{ fontSize: 12 }}>{sub}</div>}</div><button className="ibtn" aria-label="Close" onClick={onClose}><Icon n="x" /></button></div>
      <div className="db">{children}</div>
      {footer && <div className="df">{footer}</div>}
    </aside>
  </>;
}
function useEsc(fn: () => void) {
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && fn(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [fn]);
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <div className="err-box"><Icon n="crit" /> {error}</div>;
  return <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }}><div className="skel" style={{ width: '40%' }} /><div className="skel" style={{ width: '70%' }} /><div className="skel" style={{ width: '55%' }} /></div>;
}

/** Download rows as CSV (Export buttons). */
export function downloadCsv(name: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- charts (inline SVG, styled by design.css) ----------
let gid = 0;
export function Spark({ data, color = 'var(--tx2)' }: { data: (number | null)[]; color?: string }) {
  const [id] = useState(() => `sg${++gid}`);
  const vals = data.map((v) => v ?? 0);
  if (vals.length < 2 || vals.every((v) => v === 0)) return <span style={{ width: 112, height: 34, borderBottom: '1px dashed var(--line2)' }} />;
  const max = Math.max(...vals), min = Math.min(...vals), span = max - min || 1;
  const pts = vals.map((v, i) => [1 + (i * 110) / (vals.length - 1), 31 - ((v - min) / span) * 26]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1];
  return (
    <svg className="sp" viewBox="0 0 112 34" aria-hidden="true">
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" style={{ stopColor: color, stopOpacity: 0.38 }} /><stop offset="1" style={{ stopColor: color, stopOpacity: 0 }} /></linearGradient></defs>
      <path className="area" d={`${d} L111,34 L1,34 Z`} style={{ fill: `url(#${id})` }} />
      <path className="draw" pathLength={1} d={d} style={{ fill: 'none', stroke: color, strokeWidth: 1.8, strokeLinejoin: 'round', strokeLinecap: 'round' }} />
      <circle className="end" cx={last[0]} cy={last[1]} r="2.2" style={{ fill: color }} />
    </svg>
  );
}

const niceMax = (v: number) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
const tickLabel = (t: string, spanMs: number) => { const d = new Date(t); return spanMs > 2 * 86400e3 ? d.toLocaleDateString('en-GB', { month: 'short', day: 'numeric' }) : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };

export interface SeriesDef { key: string; color: string; label: string; dashed?: boolean }

/** Hover index from pointer position, mapped into viewBox units. */
function useHover(W: number, L: number, R: number, n: number, centered: boolean) {
  const [idx, setIdx] = useState<number | null>(null);
  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - b.left) / b.width) * W;
    if (x < L || x > W - R || n === 0) return setIdx(null);
    const f = (x - L) / (W - L - R);
    setIdx(Math.max(0, Math.min(n - 1, centered ? Math.floor(f * n) : Math.round(f * (n - 1)))));
  };
  return { idx, bind: { onPointerMove: onMove, onPointerLeave: () => setIdx(null) } };
}

/** Floating value card inside the chart, flips to stay in bounds. */
function ChartTip({ x, W, T, title, lines }: { x: number; W: number; T: number; title: string; lines: { color: string; text: string }[] }) {
  // size the box to its longest line (11px Inter ≈ 6.6 units a character) and keep it inside the chart
  const w = Math.min(W - 4, Math.max(120, Math.ceil(Math.max(title.length, ...lines.map((l) => l.text.length + 2)) * 6.6) + 24)), h = 22 + lines.length * 16;
  const left = Math.max(2, Math.min(W - w - 2, x + 12 + w > W ? x - 12 - w : x + 12));
  return <g className="hot" pointerEvents="none">
    <rect className="tipbox" x={left} y={T} width={w} height={h} rx="8" />
    <text className="tipmuted" x={left + 10} y={T + 15}>{title}</text>
    {lines.map((l, i) => <g key={i}><rect x={left + 10} y={T + 24 + i * 16} width="8" height="8" rx="2" style={{ fill: l.color }} /><text className="tiptext" x={left + 24} y={T + 32 + i * 16}>{l.text}</text></g>)}
  </g>;
}

/** Stacked bars (e.g. success / failed over / failed per minute). Bars grow in; hover focuses a column. */
export function StackChart({ rows, series, height = 260, fmt = fmtNum, label, width = 780 }: { rows: any[]; series: SeriesDef[]; height?: number; fmt?: (n: number) => string; label: string; width?: number }) {
  const W = width, H = height, L = 44, R = 8, T = 10, B = 22;
  const totals = rows.map((r) => series.reduce((s, x) => s + (Number(r[x.key]) || 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const bw = (W - L - R) / Math.max(rows.length, 1);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const span = rows.length > 1 ? +new Date(rows[rows.length - 1].t) - +new Date(rows[0].t) : 0;
  const every = Math.max(1, Math.ceil(rows.length / 6));
  const { idx, bind } = useHover(W, L, R, rows.length, true);
  return (
    <svg className="ch1" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} {...bind}>
      {axisTicks(max, fmt).map(([f, lab]) => <g key={f}><line className="gl" x1={L} x2={W - R} y1={y(max * f)} y2={y(max * f)} /><text x={L - 8} y={y(max * f) + 3.5} textAnchor="end">{lab}</text></g>)}
      {idx != null && <rect x={L + idx * bw} y={T} width={bw} height={H - T - B} rx="3" style={{ fill: 'var(--hover)', opacity: 0.6 }} />}
      {rows.map((r, i) => {
        let acc = 0;
        return <g key={i} className={idx != null && idx !== i ? 'dim' : ''} style={{ transition: 'opacity 140ms' }}>
          {series.map((s) => {
            const v = Number(r[s.key]) || 0; if (!v) return null;
            const y0 = y(acc), y1 = y(acc + v); acc += v;
            return <rect key={s.key} className="grow" x={L + i * bw + bw * 0.12} y={y1} width={Math.max(bw * 0.76, 1)} height={Math.max(y0 - y1, 0.8)} rx="2" style={{ fill: s.color, animationDelay: `${Math.min(i * 8, 480)}ms` }} />;
          })}
          {i % every === 0 && <text x={L + i * bw + bw / 2} y={H - 6} textAnchor="middle">{tickLabel(r.t, span)}</text>}
        </g>;
      })}
      {idx != null && rows[idx] && <ChartTip x={L + idx * bw + bw / 2} W={W} T={T} title={`${tickLabel(rows[idx].t, span)} · total ${fmt(totals[idx])}`} lines={series.map((s) => ({ color: s.color, text: `${s.label}: ${fmt(Number(rows[idx][s.key]) || 0)}` }))} />}
    </svg>
  );
}

// Gridline labels; when they would round to the same text (max 1 → 0, 0, 1, 1, 1), show plain decimals instead
const axisTicks = (max: number, fmt: (n: number) => string): [number, string][] => {
  const fs = [0, 0.25, 0.5, 0.75, 1], labs = fs.map((f) => fmt(max * f));
  return fs.map((f, i) => [f, new Set(labs).size < labs.length ? String(+(max * f).toFixed(2)) : labs[i]]);
};
/** Multi-line chart. Lines draw in; hover shows a guide, focus dots and values. */
export function LineChart({ rows, series, height = 220, fmt = fmtNum, label, area = true, width = 780 }: { rows: any[]; series: SeriesDef[]; height?: number; fmt?: (n: number) => string; label: string; area?: boolean; width?: number }) {
  const W = width, H = height, L = 48, R = 8, T = 10, B = 22;
  const all = rows.flatMap((r) => series.map((s) => Number(r[s.key]) || 0));
  const max = niceMax(Math.max(0, ...all));
  const x = (i: number) => L + (rows.length > 1 ? (i * (W - L - R)) / (rows.length - 1) : (W - L - R) / 2);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const span = rows.length > 1 ? +new Date(rows[rows.length - 1].t) - +new Date(rows[0].t) : 0;
  const every = Math.max(1, Math.ceil(rows.length / 6));
  const { idx, bind } = useHover(W, L, R, rows.length, false);
  return (
    <svg className="ch1" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} {...bind}>
      {axisTicks(max, fmt).map(([f, lab]) => <g key={f}><line className="gl" x1={L} x2={W - R} y1={y(max * f)} y2={y(max * f)} /><text x={L - 8} y={y(max * f) + 3.5} textAnchor="end">{lab}</text></g>)}
      {rows.map((r, i) => i % every === 0 && <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{tickLabel(r.t, span)}</text>)}
      {series.map((s, si) => {
        const pts = rows.map((r, i) => [x(i), y(Number(r[s.key]) || 0)]);
        const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
        return <g key={s.key}>
          {area && si === 0 && pts.length > 1 && <path className="area" d={`${d} L${x(rows.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} style={{ fill: s.color, opacity: 0.12 }} />}
          {s.dashed
            ? <path d={d} style={{ fill: 'none', stroke: s.color, strokeWidth: 2, strokeDasharray: '5 4', strokeLinejoin: 'round' }} className="area" />
            : <path className="draw" pathLength={1} d={d} style={{ fill: 'none', stroke: s.color, strokeWidth: 2, strokeLinejoin: 'round', animationDelay: `${si * 120}ms` }} />}
        </g>;
      })}
      {idx != null && rows[idx] && <g pointerEvents="none">
        <line className="guide" x1={x(idx)} x2={x(idx)} y1={T} y2={H - B} />
        {series.map((s) => <circle key={s.key} className="hot" cx={x(idx)} cy={y(Number(rows[idx][s.key]) || 0)} r="4" style={{ fill: s.color, stroke: 'var(--panel)', strokeWidth: 2 }} />)}
        <ChartTip x={x(idx)} W={W} T={T} title={tickLabel(rows[idx].t, span)} lines={series.map((s) => ({ color: s.color, text: `${s.label}: ${fmt(Number(rows[idx][s.key]) || 0)}` }))} />
      </g>}
    </svg>
  );
}
export function Legend({ items }: { items: { color: string; label: ReactNode }[] }) {
  return <div className="lg">{items.map((i, k) => <span key={k}><i style={{ background: i.color }} />{i.label}</span>)}</div>;
}
export function BarList({ items, fmt = fmtNum, cols }: { items: { name: ReactNode; value: number; tone?: string; display?: string }[]; fmt?: (n: number) => string; cols?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return <div className="blist">{items.map((i, k) => (
    <div className="bl" key={k} style={cols ? { gridTemplateColumns: cols } : undefined}><span className="nm">{i.name}</span><Bar pct={(i.value / max) * 100} tone={i.tone ?? 'a'} /><span className="vl">{i.display ?? fmt(i.value)}</span></div>
  ))}</div>;
}

// ---------- live key status over SSE ----------
/** Snapshot every 60 s plus instant pushes when any key changes state. */
export function useKeyStream() {
  const [keys, setKeys] = useState<any[] | null>(null);
  const [connected, setConnected] = useState(false);
  const [lastAt, setLastAt] = useState<number | null>(null);
  const [lastEvent, setLastEvent] = useState<any>(null);
  useEffect(() => {
    const es = new EventSource('/api/admin/keys/stream');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false); // EventSource reconnects on its own
    es.addEventListener('snapshot', (e) => { const d = JSON.parse((e as MessageEvent).data); setKeys(d.keys); setLastAt(d.at); setConnected(true); });
    es.addEventListener('change', (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setLastEvent(d.event); setLastAt(Date.now());
      if (d.key) setKeys((ks) => (ks ? (ks.some((k) => k.id === d.key.id) ? ks.map((k) => (k.id === d.key.id ? d.key : k)) : [...ks, d.key]) : ks));
    });
    return () => es.close();
  }, []);
  return { keys, connected, lastAt, lastEvent };
}

// Renders a model answer's Markdown as React elements (never raw HTML). Parser: ./markdown.ts
const mdInline = (xs: Inline[]): ReactNode[] => xs.map((x, i) => x.t === 'code' ? <code key={i}>{x.v}</code> : x.t === 'b' ? <b key={i}>{mdInline(inline(x.v))}</b> : x.t === 'i' ? <em key={i}>{mdInline(inline(x.v))}</em>
  : x.t === 'a' ? <a key={i} href={x.href} target="_blank" rel="noopener noreferrer">{x.v}</a> : <Fragment key={i}>{x.v}</Fragment>);
const mdLines = (ls: Inline[][]) => ls.map((l, i) => <Fragment key={i}>{i > 0 && <br />}{mdInline(l)}</Fragment>);
export function Markdown({ text }: { text: string }) {
  return <div className="md">{parseMd(text).map((b, i) => b.t === 'h' ? <div key={i} className={`mdh h${Math.min(b.level, 3)}`} role="heading" aria-level={b.level}>{mdInline(b.v)}</div>
    : b.t === 'ul' ? <ul key={i}>{b.items.map((it, j) => <li key={j}>{mdInline(it)}</li>)}</ul>
    : b.t === 'ol' ? <ol key={i}>{b.items.map((it, j) => <li key={j}>{mdInline(it)}</li>)}</ol>
    : b.t === 'quote' ? <blockquote key={i}>{mdLines(b.lines)}</blockquote>
    : b.t === 'code' ? <pre key={i} className="code" aria-label={b.lang ? `${b.lang} code` : 'code'}>{b.v}</pre>
    : b.t === 'hr' ? <hr key={i} />
    : b.t === 'table' ? <div key={i} className="md-table"><table><thead><tr>{b.head.map((c, j) => <th key={j}>{mdInline(c)}</th>)}</tr></thead>
        <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{mdInline(c)}</td>)}</tr>)}</tbody></table></div>
    : <p key={i}>{mdLines(b.lines)}</p>)}</div>;
}
