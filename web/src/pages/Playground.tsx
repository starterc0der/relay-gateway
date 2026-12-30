import { useEffect, useRef, useState } from 'react';
import { readEvents } from '../sse';
import { api, useApi, useApp, Card, PageHead, Field, Input, Select, Switch, Seg, St, Icon, Empty, Loading, CopyBtn, fmtMs, fmtUsd, fmtInt, initials, ERROR_LABEL, Markdown } from '../lib';

type Lang = 'curl' | 'python' | 'js';

export function Playground() {
  const { status } = useApp();
  const { data, error } = useApi<any>('/api/admin/playground', { poll: false });
  const [f, setF] = useState({ clientId: '', route: '', system: 'You answer questions about a GitHub repository.', user: '', max_tokens: '2048', temperature: '0.2', stream: true });
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [lang, setLang] = useState<Lang>('curl');
  const stop = useRef<AbortController | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  // follow a live answer as it grows, unless the reader has scrolled up
  useEffect(() => {
    const el = answer.current;
    if (res?.live && el && el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
  }, [res?.text, res?.live]);
  if (!data) return <Loading error={error} />;

  const client = data.clients.find((c: any) => String(c.id) === f.clientId) ?? data.clients[0];
  const routes: string[] = client ? data.routes.filter((r: string) => !client.allowed_routes.length || client.allowed_routes.includes(r)) : [];
  const route = routes.includes(f.route) ? f.route : routes[0] ?? '';
  const set = (k: string) => (v: any) => setF({ ...f, [k]: v });

  const send = async () => {
    if (!client || !route || !f.user.trim() || busy) return;
    setBusy(true); setErr(''); setRes(null);
    const body = { clientId: client.id, route, system: f.system, user: f.user, max_tokens: Number(f.max_tokens), temperature: Number(f.temperature), stream: f.stream };
    const ctrl = (stop.current = new AbortController());
    const live = { status: 200, requestId: '', text: '', error: null as string | null, trace: null as any, live: true };
    try {
      if (!f.stream) return setRes(await api('/api/admin/playground', { body }));
      const r = await fetch('/api/admin/playground', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', signal: ctrl.signal });
      if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) { // validation error, or failed before any word
        const j = await r.json().catch(() => null);
        if (r.status === 401) window.dispatchEvent(new Event('relay:unauth'));
        if (!r.ok) throw new Error(j?.message ?? j?.error ?? `HTTP ${r.status}`);
        return setRes(j);
      }
      live.requestId = r.headers.get('x-relay-request-id') ?? '';
      setRes({ ...live });
      const rd = r.body!.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        const { update, rest } = readEvents(buf + dec.decode(value, { stream: true }));
        buf = rest;
        live.text += update.text;
        if (update.error) live.error = update.error;
        if (update.relay) Object.assign(live, { status: update.relay.status, requestId: update.relay.requestId, trace: update.relay.trace });
        setRes({ ...live });
      }
      setRes({ ...live, live: false });
    } catch (e: any) {
      if (e.name === 'AbortError') setRes({ ...live, live: false, error: live.text ? null : 'Stopped before the first word.', stopped: true });
      else setErr(e.message);
    } finally { setBusy(false); stop.current = null; }
  };

  const base = status?.baseUrl || location.origin;
  const key = client ? `${client.prefix}…` : 'YOUR_RELAY_KEY';
  const msgs = [...(f.system.trim() ? [{ role: 'system', content: f.system }] : []), { role: 'user', content: f.user || 'Hello' }];
  const payload = { model: route, messages: msgs, max_tokens: Number(f.max_tokens) || 512, temperature: Number(f.temperature) || 0 };
  const pyMsgs = JSON.stringify(msgs);
  const code: Record<Lang, string> = {
    curl: `# Send through Relay as ${client?.name ?? 'your client'} (paste the client's full key)\ncurl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(payload).replace(/'/g, "'\\''")}'`,
    python: `from openai import OpenAI\n\nclient = OpenAI(base_url="${base}/v1", api_key="${key}")\nr = client.chat.completions.create(model="${route}", messages=${pyMsgs}, max_tokens=${payload.max_tokens}, temperature=${payload.temperature})\nprint(r.choices[0].message.content)`,
    js: `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "${base}/v1", apiKey: "${key}" });\nconst r = await client.chat.completions.create({ model: "${route}", messages: ${pyMsgs}, max_tokens: ${payload.max_tokens}, temperature: ${payload.temperature} });\nconsole.log(r.choices[0].message.content);`,
  };

  const t = res?.trace;
  const outcome = !res ? null : res.live ? { tone: 'cool', icon: 'pulse', label: 'Streaming…' } : res.stopped ? { tone: 'off', icon: 'pause', label: 'Stopped' } : t?.error_class === 'guardrail' ? { tone: 'warn', icon: 'shield', label: 'Blocked by guardrail' } : res.status === 200 && !res.error ? (t?.attempts > 1 ? { tone: 'cool', icon: 'refresh', label: 'Failed over' } : { tone: 'ok', icon: 'okCircle', label: 'Success' }) : { tone: 'down', icon: 'crit', label: 'Failed' };

  return <>
    <PageHead title="Playground" sub="Send a test request through Relay as a real client and watch which key serves it.">
      <button className="btn" onClick={() => { setRes(null); setErr(''); setF({ ...f, user: '' }); }}><Icon n="x" />Clear</button>
    </PageHead>
    {!data.clients.length ? <Card><Empty icon="clients" title="No client with an active key" text="Create a client in Clients first. The Playground sends requests as one of them." /></Card> :
    <div className="row pg-row" style={{ alignItems: 'flex-start' }}>
      <div style={{ flex: '1 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Card title="Request" sub="through the live gateway">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Send as client" style={{ flex: 1 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><span className="av" style={{ width: 28, height: 28, borderRadius: 9, fontSize: 11, flex: 'none' }}>{initials(client.name)}</span>
                  <div style={{ flex: 1, minWidth: 0 }}><Select label="Client" value={String(client.id)} onChange={set('clientId')} options={data.clients.map((c: any) => ({ v: String(c.id), l: c.name }))} /></div></div>
              </Field>
              <Field label="Virtual model" style={{ flex: 1 }}><Select label="Virtual model" mono value={route} onChange={set('route')} options={routes.map((r) => ({ v: r, l: r }))} /></Field>
            </div>
            <Field label="System"><textarea className="inp" rows={2} aria-label="System prompt" value={f.system} onChange={(e) => set('system')(e.target.value)} /></Field>
            <Field label="User" hint="Ctrl+Enter sends"><textarea className="inp" rows={4} aria-label="User message" value={f.user} placeholder="Ask something your chatbot would ask" onChange={(e) => set('user')(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send(); }} /></Field>
            <div className="row" style={{ gap: 12 }}>
              <Field label="Max tokens" style={{ flex: 1 }}><Input mono value={f.max_tokens} onChange={(v) => set('max_tokens')(v.replace(/\D/g, ''))} aria-label="Max tokens" /></Field>
              <Field label="Temperature" style={{ flex: 1 }}><Input mono value={f.temperature} onChange={(v) => set('temperature')(v.replace(/[^\d.]/g, ''))} aria-label="Temperature" /></Field>
              <Field label="Stream" style={{ flex: 1 }}><div style={{ height: 34, display: 'flex', alignItems: 'center' }}><Switch on={f.stream} onChange={set('stream')} label="Stream" /></div></Field>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {busy && f.stream ? <button className="btn" onClick={() => stop.current?.abort()}><Icon n="pause" />Stop</button>
                : <button className="btn pri" disabled={busy || !route || !f.user.trim()} onClick={send}><Icon n="play" />{busy ? 'Sending…' : 'Send request'}</button>}
              <span className="t3">Counts as real traffic for {client.name}.</span>
            </div>
          </div>
        </Card>
        <Card title="Copy as code" sub="same request, ready to paste">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ alignSelf: 'flex-start' }}><Seg label="Language" value={lang} onChange={setLang} options={[{ v: 'curl', l: 'curl' }, { v: 'python', l: 'Python' }, { v: 'js', l: 'JavaScript' }]} /></div>
            <div className="code" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{code[lang]}</div>
            <div><CopyBtn text={code[lang]} /></div>
          </div>
        </Card>
      </div>

      <div className="pg-right" style={{ flex: '1 1 520px', minWidth: 0 }}>
        <Card title="Response" sub={res?.live ? 'words arrive as the model writes' : res ? `${res.status}${res.status === 200 ? ' OK' : ''}` : busy ? 'waiting for the gateway…' : ''} right={outcome && <St tone={outcome.tone} icon={outcome.icon}>{outcome.label}</St>}>
          {err ? <div className="callout down" role="alert"><Icon n="crit" />{err}</div>
          : !res ? <Empty icon={busy ? 'clock' : 'terminal'} title={busy ? 'Sending…' : 'No request yet'} text={busy ? 'Relay is working through the fallback chain.' : 'Send a request to see which key and model answer, and every try on the way.'} />
          : <div className="pg-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {[['Served by', t?.key_label ?? '—', t?.model], ['Latency', fmtMs(t?.latency_ms)], ['Tokens in / out', t ? `${fmtInt(t.tokens_in)} / ${fmtInt(t.tokens_out)}` : '—'], ['Cost', t ? fmtUsd(t.cost) : '—', t?.list_cost > t?.cost ? `equivalent ${fmtUsd(t.list_cost)}` : undefined]].map(([l, v, s]) =>
                <div key={l} className="fcard" style={{ padding: '10px 12px', gap: 2, minWidth: 0, flex: l === 'Served by' ? '1.7 1 170px' : '1 1 100px' }}><span className="t3" style={{ fontSize: 11.5 }}>{l}</span><span className="n fg" style={{ fontSize: l === 'Served by' ? 13.5 : 15, fontWeight: 600, whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.3 }}>{v}</span>{s && <span className="t3 mono" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{s}</span>}</div>)}
            </div>
            <div ref={answer} className="fcard pg-answer" style={{ background: 'var(--bg)' }} tabIndex={0} aria-label="Assistant answer" aria-live="polite" aria-busy={!!res.live}><span className="sec">Assistant</span>
              {res.text ? <Markdown text={res.text} /> : res.live ? <p className="t3">Waiting for the first word…</p> : !res.error && <p className="t3">{t && t.tokens_out >= Number(f.max_tokens) ? `Empty answer: the model spent all ${f.max_tokens} tokens thinking before it wrote anything. Raise Max tokens and send again.` : '(empty answer)'}</p>}
              {res.error && <p className="fg" style={{ color: 'var(--down)' }}>{res.error}</p>}
            </div>
            {t?.guard && <GuardPanel g={t.guard} />}
            {t?.attempt_log?.length > 0 && <>
              <div className="sec">Failover path</div>
              <div className="tl">{t.attempt_log.map((a: any, i: number) => {
                const ok = a.status === 200, lab = ok ? { label: '200 OK', icon: 'okCircle' } : ERROR_LABEL[a.cls] ?? { label: String(a.status), icon: 'crit' };
                const last = i === t.attempt_log.length - 1;
                return <div key={i} className="tli" style={{ gridTemplateColumns: '70px 18px 1fr' }}><span className="tm">Attempt {i + 1}</span><div className="rail2"><i style={{ background: ok ? 'var(--ok)' : 'var(--down)' }} /><u /></div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}><div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><span className="mono fg" style={{ fontWeight: 500 }}>{a.key}</span><span className="mono t2" style={{ fontSize: 12 }}>{a.model}</span><St tone={ok ? 'ok' : 'down'} icon={lab.icon} sq>{lab.label}</St><span className="n t2">{fmtMs(a.ms)}</span></div>
                    {!ok && a.message && <span className="t3" style={{ fontSize: 12 }}>{a.message}</span>}
                    {last && ok && i > 0 && <span className="t3" style={{ fontSize: 12 }}>Failed over automatically. The client saw one successful response.</span>}</div></div>;
              })}</div>
            </>}
            <span className="t3" style={{ fontSize: 12 }}>Request ID <span className="mono">{res.requestId}</span> · also in Request Logs</span>
          </div>}
        </Card>
      </div>
    </div>}
  </>;
}

// What the client's guardrails did to this request, and the messages exactly as the model received them.
function GuardPanel({ g }: { g: any }) {
  const text = (c: any) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((p: any) => p?.type === 'text').map((p: any) => p.text).join('\n') : '');
  const rules = [g.system && 'system prompt added', g.phrases && `${g.phrases} blocked phrase${g.phrases > 1 ? 's' : ''} checked${g.output ? ' on the request and the answer' : ' on the request'}`, g.pii && 'personal data hidden'].filter(Boolean);
  return <>
    <div className="sec">Guardrails</div>
    {g.blocked && <div className="callout warn" role="status"><Icon n="shield" /><span>{g.blocked === 'request' ? 'The request matched a blocked phrase. No provider was called and the client got 400 guardrail_blocked.' : 'The answer matched a blocked phrase. The client got guardrail_blocked instead of it.'}</span></div>}
    <span className="t2">{rules.join(' · ')}</span>
    {g.blocked !== 'request' && <details><summary className="t2" style={{ cursor: 'pointer' }}>Messages as the model received them</summary>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>{g.sent.map((m: any, i: number) =>
        <div key={i} className="code" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}><span className="t3">{m.role}: </span>{text(m.content)}</div>)}</div>
    </details>}
  </>;
}
