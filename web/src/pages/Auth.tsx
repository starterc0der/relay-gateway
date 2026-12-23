import { useState, type FormEvent, type ReactNode } from 'react';
import { Logo, api, Icon, useApp } from '../lib';

export function AuthShell({ theme, title, sub, children }: { theme: string; title: string; sub: string; children: ReactNode }) {
  return (
    <div className={`rl ${theme}`}>
      <div className="center-page">
        <div className="card auth-card">
          <div className="cb2" style={{ padding: 32, display: 'flex', flexDirection: 'column', gap: 20 }}>
            <div className="brand" style={{ padding: 0 }}><span className="mk"><Logo /></span>Relay</div>
            <div><h1 style={{ fontSize: 22, fontWeight: 600 }}>{title}</h1><p className="t2" style={{ marginTop: 6 }}>{sub}</p></div>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

export function AuthPage({ mode, onDone }: { mode: 'setup' | 'login'; onDone: () => void }) {
  const { theme } = useApp();
  const [f, setF] = useState({ name: '', email: '', password: '', code: '' });
  const [needCode, setNeedCode] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      if (mode === 'setup') await api('/api/admin/auth/setup', { body: { name: f.name, email: f.email, password: f.password } });
      else await api('/api/admin/auth/login', { body: { email: f.email, password: f.password, code: f.code || undefined } });
      onDone();
    } catch (e: any) {
      if (e.code === 'totp_required') setNeedCode(true);
      setErr(e.message);
    } finally { setBusy(false); }
  };

  return (
    <AuthShell theme={theme} title={mode === 'setup' ? 'Create the owner account' : 'Sign in to Relay'}
      sub={mode === 'setup' ? 'This is a fresh install. The first account becomes the workspace Owner.' : 'Operator dashboard for your LLM key gateway.'}>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {mode === 'setup' && <div className="fld"><label htmlFor="nm">Your name</label><div className="inp"><input id="nm" value={f.name} onChange={set('name')} autoComplete="name" required /></div></div>}
        <div className="fld"><label htmlFor="em">Email</label><div className="inp"><Icon n="mail" /><input id="em" type="email" value={f.email} onChange={set('email')} autoComplete="username" required /></div></div>
        <div className="fld"><label htmlFor="pw">Password</label><div className="inp"><Icon n="lock" /><input id="pw" type="password" value={f.password} onChange={set('password')} autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} required minLength={mode === 'setup' ? 10 : undefined} /></div>
          {mode === 'setup' && <span className="hint">At least 10 characters.</span>}</div>
        {needCode && <div className="fld"><label htmlFor="cd">Authenticator code</label><div className="inp mono"><Icon n="shield" /><input id="cd" inputMode="numeric" autoComplete="one-time-code" value={f.code} onChange={set('code')} autoFocus /></div></div>}
        {err && <div className="callout down" role="alert"><Icon n="crit" />{err}</div>}
        <button className="btn pri" style={{ justifyContent: 'center', height: 40 }} disabled={busy}>{mode === 'setup' ? 'Create account' : 'Sign in'}</button>
      </form>
      {mode === 'login' && <><div className="hr" /><p className="t3" style={{ fontSize: 12, textAlign: 'center' }}>Forgot your password? Ask a workspace Owner to re-invite you.</p></>}
    </AuthShell>
  );
}
