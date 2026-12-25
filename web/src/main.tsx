import { StrictMode, useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import './design.css';
import './app.css';
import './motion.css';
import { AppCtx, api, Icon, type RangeKey } from './lib';
import { Layout } from './Layout';
import { AuthPage } from './pages/Auth';
import { Overview } from './pages/Overview';
import { Keys } from './pages/Keys';
import { KeyDetail } from './pages/KeyDetail';
import { Routing } from './pages/Routing';
import { Clients } from './pages/Clients';
import { ClientDetail } from './pages/ClientDetail';
import { Usage } from './pages/Usage';
import { Logs } from './pages/Logs';
import { Alerts } from './pages/Alerts';
import { Health } from './pages/Health';
import { Playground } from './pages/Playground';
import { Settings } from './pages/Settings';
import { Portal } from './pages/Portal';

const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} } };

function AdminApp() {
  const [auth, setAuth] = useState<'loading' | 'setup' | 'login' | 'in'>('loading');
  const [me, setMe] = useState<any>(null);
  const [range, setRange] = useState<RangeKey>((store.get('relay.range') as RangeKey) || '24h');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const [live, setLive] = useState(store.get('relay.live') !== '0');
  // Default follows the OS (dark or light); an explicit toggle is remembered.
  const sysTheme = () => (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  const [theme, setThemeState] = useState<'dark' | 'light'>((store.get('relay.theme') as any) || sysTheme());
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const h = () => { if (!store.get('relay.theme')) setThemeState(sysTheme()); };
    mq.addEventListener('change', h); return () => mq.removeEventListener('change', h);
  }, []);
  /** Circular reveal that fills the screen from the click point (View Transitions API). */
  const setTheme = useCallback((next: 'dark' | 'light', from?: { x: number; y: number }) => {
    store.set('relay.theme', next);
    const doc = document as any;
    if (!doc.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) { setThemeState(next); return; }
    const x = from?.x ?? innerWidth - 60, y = from?.y ?? 30;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const t = doc.startViewTransition(() => flushSync(() => setThemeState(next)));
    t.ready.then(() => document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 650, easing: 'cubic-bezier(.4,0,.2,1)', pseudoElement: '::view-transition-new(root)' },
    ));
  }, []);
  const [status, setStatus] = useState<any>(null);
  const [toasts, setToasts] = useState<{ id: number; title: string; text?: string; kind: string }[]>([]);

  const check = useCallback(async () => {
    try { setMe(await api('/api/admin/auth/me')); setAuth('in'); }
    catch { const s = await api('/api/admin/auth/state').catch(() => ({ needsSetup: false })); setAuth(s.needsSetup ? 'setup' : 'login'); }
  }, []);
  useEffect(() => { void check(); const h = () => setAuth('login'); window.addEventListener('relay:unauth', h); return () => window.removeEventListener('relay:unauth', h); }, [check]);

  const refreshStatus = useCallback(() => { api('/api/admin/status').then(setStatus).catch(() => {}); }, []);
  useEffect(() => { if (auth !== 'in') return; refreshStatus(); const t = setInterval(refreshStatus, 10_000); return () => clearInterval(t); }, [auth, refreshStatus]);
  useEffect(() => { store.set('relay.range', range); store.set('relay.live', live ? '1' : '0'); document.body.style.background = theme === 'light' ? '#d9dce1' : '#121417'; }, [range, live, theme]);

  const toast = useCallback((title: string, text?: string, kind = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, title, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  const ctx = { range, setRange, custom, setCustom, live, setLive, theme, setTheme, status, refreshStatus, me, toast };
  if (auth === 'loading') return <div className={`rl ${theme}`} />;
  if (auth !== 'in') return <AppCtx.Provider value={ctx}><AuthPage mode={auth} onDone={check} /></AppCtx.Provider>;

  return (
    <AppCtx.Provider value={ctx}>
      <Layout>
        <Routes>
          <Route path="/" element={<Overview />} />
          <Route path="/keys" element={<Keys />} />
          <Route path="/keys/:id" element={<KeyDetail />} />
          <Route path="/routing" element={<Routing />} />
          <Route path="/clients" element={<Clients />} />
          <Route path="/clients/:id" element={<ClientDetail />} />
          <Route path="/usage" element={<Usage />} />
          <Route path="/logs" element={<Logs />} />
          <Route path="/alerts" element={<Alerts />} />
          <Route path="/health" element={<Health />} />
          <Route path="/playground" element={<Playground />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<div className="empty"><h3>Page not found</h3></div>} />
        </Routes>
      </Layout>
      <div className={`rl ${theme}`} style={{ minHeight: 0, display: 'contents' }}>
        <div className="toasts">{toasts.map((t) => <div key={t.id} className="toast" role="status"><Icon n={t.kind === 'down' ? 'crit' : t.kind === 'warn' ? 'warn' : 'okCircle'} c={t.kind === 'down' ? 'tdown' : t.kind === 'warn' ? 'twarn' : 'tok'} /><div><b>{t.title}</b>{t.text && <span>{t.text}</span>}</div></div>)}</div>
      </div>
    </AppCtx.Provider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/portal/*" element={<Portal />} />
        <Route path="*" element={<AdminApp />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
