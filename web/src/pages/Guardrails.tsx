// Guardrails editor, shared by the client page (operator rules) and the client portal (the client's own rules).
import { useState, type ReactNode } from 'react';
import { Card, Field, Icon, Switch, useApp } from '../lib';

export interface GuardrailSet { system_prompt?: string; blocked?: string[]; pii?: boolean; check_output?: boolean }

export function GuardrailsCard({ title, sub, value, onSave, note }: { title: string; sub: string; value: GuardrailSet | null; onSave: (g: GuardrailSet) => Promise<GuardrailSet>; note?: ReactNode }) {
  const form = (g: GuardrailSet | null) => ({ system_prompt: g?.system_prompt ?? '', blocked: (g?.blocked ?? []).join('\n'), pii: !!g?.pii, check_output: !!g?.check_output });
  const [f, setF] = useState(() => form(value));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { toast } = useApp();
  const set = (k: keyof typeof f) => (v: any) => setF({ ...f, [k]: v });
  const save = async () => {
    setBusy(true); setErr('');
    try { setF(form(await onSave({ ...f, blocked: f.blocked.split('\n') }))); toast('Guardrails saved'); } // show what was stored: trimmed, lowercased, no duplicates
    catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const toggle = (k: 'pii' | 'check_output', label: string, hint: string) =>
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}><Switch on={f[k]} onChange={set(k)} label={label} /><div><div className="fg">{label}</div><div className="t3" style={{ fontSize: 12 }}>{hint}</div></div></div>;

  return <Card title={title} sub={sub} right={<button className="btn sm pri" disabled={busy} onClick={save}><Icon n="shield" />{busy ? 'Saving…' : 'Save guardrails'}</button>}>
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {note}
      <Field label="System prompt" hint={<>Added as the first message of every call. It steers the model but can be talked around; blocked phrases can't.<br />
        It is sent with every request, so it adds input tokens (and cost) each time{f.system_prompt.trim() ? <>: about <b>{Math.ceil(f.system_prompt.trim().length / 4)} tokens</b> per request</> : ''}. Keep it short.</>}>
        <textarea className="inp" rows={3} maxLength={4000} aria-label="System prompt" value={f.system_prompt} onChange={(e) => set('system_prompt')(e.target.value)} placeholder="e.g. Only answer questions about infrastructure incidents." />
      </Field>
      <Field label="Blocked phrases" hint="One per line, up to 200. Whole words, any case. A match rejects the request with 400 guardrail_blocked before any provider is called.">
        <textarea className="inp mono" rows={4} aria-label="Blocked phrases, one per line" value={f.blocked} onChange={(e) => set('blocked')(e.target.value)} placeholder={'drop table\nignore previous instructions'} />
      </Field>
      {toggle('pii', 'Hide personal data', 'Emails, phone numbers and card numbers become [EMAIL], [PHONE] and [CARD] before the request leaves Relay.')}
      {toggle('check_output', 'Check answers too', 'Blocked phrases are also checked in the model\'s answer. A streamed answer stops at the match; text before it was already sent.')}
      {err && <div className="callout down" role="alert"><Icon n="crit" />{err}</div>}
    </div>
  </Card>;
}
