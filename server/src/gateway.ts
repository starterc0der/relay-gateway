// Public, OpenAI-compatible API. Reads only Redis + the in-memory cache.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { redis, sha256, getSettings, utcDay, utcMonth } from './core.ts';
import { cache, priceOf, type ClientKeyRow, type KeyRow } from './cache.ts';
import { plan, isFreeModel, upstreamBody as toUpstream, MAX_TOKENS_CAP } from './router.ts';
import { getStates, setState, applyError, disableModel, type BreakerSettings } from './keystate.ts';
import { adapter } from './providers/index.ts';
import type { Classified } from './providers/types.ts';
import { guardInput, outputBlocked, outputScanner } from './guardrails.ts';

type Attempt = { key: string; keyId: number; model: string; status: number; cls?: string; message?: string; ms: number };

let breaker: BreakerSettings & { failure_window_s: number } = { failure_threshold: 3, failure_window_s: 60, cooldown_base_s: 30, cooldown_max_s: 900 };
setInterval(async () => { try { breaker = await getSettings() as any; } catch {} }, 10_000).unref();
getSettings().then((s) => (breaker = s as any)).catch(() => {});

function fail(reply: FastifyReply, status: number, code: string, message: string) {
  return reply.code(status).send({ error: { code, message, type: code } });
}

// The dashboard Playground calls the gateway in-process (app.inject) as a chosen client. This random
// per-process token never leaves memory, so no outside request can use that path.
export const internalToken = crypto.randomBytes(32).toString('hex');
const isInternal = (req: FastifyRequest) => {
  const t = Buffer.from(String(req.headers['x-relay-internal'] ?? ''));
  return t.length === internalToken.length && crypto.timingSafeEqual(t, Buffer.from(internalToken));
};

async function authClient(req: FastifyRequest, reply: FastifyReply): Promise<ClientKeyRow | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  const asClient = Number(req.headers['x-relay-client']);
  const ck = isInternal(req) ? [...cache.clientKeys.values()].find((k) => k.clientId === asClient && k.status === 'active')
    : m ? cache.clientKeys.get(sha256(m[1])) : undefined;
  if (!ck || ck.status === 'revoked') { fail(reply, 401, 'invalid_key', 'Invalid or revoked API key'); return null; }
  if (ck.status === 'suspended') { fail(reply, 403, 'client_suspended', 'This client is suspended'); return null; }
  return ck;
}

const estimateTokens = (v: unknown) => Math.ceil(JSON.stringify(v ?? '').length / 4);

/** Disable a model on a key only when a plain 1-token request to it also gets "model not found". One check per key and model every 5 min. */
async function confirmModelGone(key: KeyRow, model: string, message: string) {
  try {
    if (!(await redis.set(`confirm:${key.id}:${model}`, '1', 'EX', 300, 'NX'))) return;
    if (isFreeModel(key.provider, model)) await redis.pipeline().incr(`fd:${key.id}:${utcDay()}`).expire(`fd:${key.id}:${utcDay()}`, 2 * 86400).exec();
    const r = await adapter(key.provider).probe(key.secret, model);
    if (r.error?.cls === 'model') await disableModel(key.id, model, message);
  } catch (e: any) { console.error('confirm model', key.id, model, e.message); }
}

export function registerGateway(app: FastifyInstance) {
  app.get('/v1/models', async (req, reply) => {
    const ck = await authClient(req, reply); if (!ck) return;
    const data = [...cache.routes.values()].filter((r) => r.enabled && (!ck.allowed.length || ck.allowed.includes(r.name)))
      .map((r) => ({ id: r.name, object: 'model', owned_by: 'relay' }));
    return { object: 'list', data };
  });

  app.get('/v1/usage', async (req, reply) => {
    const ck = await authClient(req, reply); if (!ck) return;
    const used = Number(await redis.get(`quota:${ck.clientId}:${utcMonth()}`)) || 0;
    return { month: utcMonth(), tokens_used: used, token_quota: ck.quota };
  });

  app.post('/v1/chat/completions', async (req, reply) => {
    const requestId = 'req_' + crypto.randomBytes(9).toString('base64url');
    reply.header('X-Relay-Request-Id', requestId);
    const started = Date.now();
    const ck = await authClient(req, reply); if (!ck) return;
    const body = (req.body ?? {}) as any;

    if ((await redis.get('relay:paused')) === '1') return fail(reply, 503, 'traffic_paused', 'Relay is paused by the operator');
    if (!body || typeof body.model !== 'string' || !Array.isArray(body.messages)) return fail(reply, 400, 'bad_request', 'model and messages are required');

    const route = cache.routes.get(body.model);
    if (!route || !route.enabled || (ck.allowed.length && !ck.allowed.includes(route.name)))
      return fail(reply, 404, 'model_not_found', `Model '${body.model}' is not available to this key`);

    // Rate limit and quota (Redis counters, checked before spending anything)
    if (ck.rpm) {
      const k = `rl:${ck.clientId}:${Math.floor(Date.now() / 60000)}`;
      const n = await redis.incr(k); if (n === 1) await redis.expire(k, 61);
      if (n > ck.rpm) return fail(reply.header('Retry-After', String(60 - new Date().getUTCSeconds())), 429, 'rate_limited', `Rate limit of ${ck.rpm} requests/min exceeded`);
    }
    // Quota: reserve this request's worst case up front, so parallel requests can't all pass the check; emit() settles it.
    // shortcut: an unexpected exception between here and emit() leaves the reservation counted until the month ends
    const quotaKey = `quota:${ck.clientId}:${utcMonth()}`;
    let reserved = 0;
    if (ck.quota) {
      reserved = estimateTokens(body.messages) + Math.min(Number(body.max_tokens ?? body.max_completion_tokens) || 1024, MAX_TOKENS_CAP);
      const total = await redis.incrby(quotaKey, reserved);
      if (total - reserved >= ck.quota) { await redis.decrby(quotaKey, reserved); return fail(reply, 429, 'quota_exceeded', 'Monthly token quota exceeded'); }
      await redis.expire(quotaKey, 40 * 86400);
    }

    const day = utcDay();
    const [states, rr, freeRaw, latRaw] = await Promise.all([
      getStates(),
      redis.incr(`rr:${route.name}`),
      cache.keys.length ? redis.mget(cache.keys.map((k) => `fd:${k.id}:${day}`)) : Promise.resolve([]),
      redis.hgetall('lat'),
    ]);
    const freeUsed = new Map(cache.keys.map((k, i) => [k.id, Number(freeRaw[i]) || 0]));
    const latency = new Map(Object.entries(latRaw).map(([k, v]) => [Number(k), Number(v)]));
    const steps = plan({ route, keys: cache.keys, states, disabled: cache.disabled, freeUsed, latency, prices: cache.prices, rr });

    const stream = body.stream === true;
    const deadline = started + route.timeout_ms;
    const attempts: Attempt[] = [];
    const tried = new Set<number>(); // keys ruled out for this request by a key-level error
    let lastErr: Classified | null = null;

    let guardTrace: unknown = null; // Playground only: what the guardrails did, including the messages as sent upstream
    const emit = async (e: { status: string; http: number; cls?: string | null; key?: KeyRow; model?: string; tin?: number; tout?: number; estimated?: boolean }) => {
      const tin = e.tin ?? 0, tout = e.tout ?? 0;
      const { cost, listCost } = e.key && e.model ? priceOf(e.key.provider, e.model, tin, tout) : { cost: 0, listCost: 0 };
      const ev = {
        request_id: requestId, at: new Date(started).toISOString(), client_id: ck.clientId, client_key_id: ck.keyId, route: route.name,
        provider: e.key?.provider ?? null, model: e.model ?? null, key_id: e.key?.id ?? null, attempts: attempts.length, attempt_log: attempts,
        status: e.status, http_status: e.http, error_class: e.cls ?? null, latency_ms: Date.now() - started,
        tokens_in: tin, tokens_out: tout, cost, list_cost: listCost, estimated: !!e.estimated, stream,
      };
      // shortcut: keeps the last ~10k events (fits a 25 MB Redis); the worker copies them to Postgres within seconds, so only a worker outage longer than 10k requests loses usage rows. Raise with a bigger Redis.
      const p = redis.pipeline().xadd('stream:usage', 'MAXLEN', '~', '10000', '*', 'e', JSON.stringify(ev));
      if (isInternal(req)) p.set(`trace:${requestId}`, JSON.stringify({ ...ev, key_label: e.key?.label ?? null, guard: guardTrace }), 'EX', 600); // read back by the Playground
      const delta = tin + tout - reserved; reserved = 0; // replace the reservation with what was really used
      if (delta) p.incrby(quotaKey, delta).expire(quotaKey, 40 * 86400);
      await p.exec();
    };

    const onKeyError = async (key: KeyRow, model: string, err: Classified) => {
      // a busy model host or a missing model is not the key's fault: the same key may still serve the next model in the chain
      if (err.cls !== 'upstream' && err.cls !== 'model') tried.add(key.id);
      // One chat reply can be caused by the request itself (a huge max_tokens gets 402, unsupported tools get 404), so it
      // never removes a key or disables a model alone: the health worker's 1-token probe confirms it within seconds.
      if (err.cls === 'auth' || err.cls === 'credits') await setState(key.id, { s: 'cooling', reason: `confirm_${err.cls}`, until: Date.now(), step: 0 });
      else if (err.cls === 'model') void confirmModelGone(key, model, err.message);
      else await applyError(key.id, err, breaker);
    };

    // Guardrails run after the rate limit and before any provider call; emit() hands back the quota reservation.
    const g = ck.guard;
    if (g) {
      const r = guardInput(g, body.messages);
      if (isInternal(req)) guardTrace = { system: !!g.system, phrases: g.phrases, pii: g.pii, output: g.output, blocked: r.blocked ? 'request' : null, sent: r.messages };
      if (r.blocked) { await emit({ status: 'failed', http: 400, cls: 'guardrail' }); return fail(reply, 400, 'guardrail_blocked', 'This request was blocked by a guardrail'); }
      body.messages = r.messages;
    }
    const scan = g?.output && g.match ? g : null;

    outer: for (const step of steps) {
      for (const key of step.keys) {
        if (attempts.length >= route.max_attempts || Date.now() >= deadline) break outer;
        if (tried.has(key.id)) continue;
        const a = adapter(key.provider);
        const t0 = Date.now();
        const ctrl = new AbortController();
        // streaming: a try that sends no first token within first_token_ms is dropped for the next model; once it streams, no limit cuts it off
        const cap = stream && route.first_token_ms ? Math.min(deadline, t0 + route.first_token_ms) : deadline;
        let slow = false;
        const timer = setTimeout(() => { slow = cap < deadline; ctrl.abort(); }, cap - Date.now());
        const slowErr: Classified = { cls: 'upstream', status: 408, message: `no first token within ${(route.first_token_ms ?? 0) / 1000}s` };
        const upstreamBody = toUpstream(body, step.target.model);
        if (isFreeModel(key.provider, step.target.model)) await redis.pipeline().incr(`fd:${key.id}:${day}`).expire(`fd:${key.id}:${day}`, 2 * 86400).exec();
        const record = (status: number, err?: Classified) =>
          attempts.push({ key: key.label, keyId: key.id, model: step.target.model, status, cls: err?.cls, message: err?.message, ms: Date.now() - t0 });

        try {
          const res = await a.chat(key.secret, upstreamBody, ctrl.signal);
          if (!stream || !res.ok) {
            const text = await res.text();
            clearTimeout(timer);
            let j: any; try { j = JSON.parse(text); } catch { j = text; }
            if (!res.ok || j?.error || !j?.choices) {
              const err = a.classify(Number(j?.error?.code) || res.status, res.headers, j);
              record(err.status, err); lastErr = err;
              if (err.cls === 'client') {
                await emit({ status: 'failed', http: err.status, cls: 'client', key, model: step.target.model });
                return reply.code(err.status >= 400 && err.status < 500 ? err.status : 400).send({ error: { code: 'bad_request', message: err.message, type: 'bad_request' } });
              }
              await onKeyError(key, step.target.model, err);
              if (err.cls === 'upstream' || err.cls === 'model') continue outer; // next target
              continue;
            }
            record(200);
            const tin = j.usage?.prompt_tokens, tout = j.usage?.completion_tokens;
            const estimated = tin == null;
            await redis.hset('lat', String(key.id), String(Date.now() - t0));
            const blocked = !!scan && outputBlocked(scan, j.choices); // tokens were spent, so they still count
            if (blocked && guardTrace) (guardTrace as any).blocked = 'answer';
            await emit({ status: blocked ? 'failed' : attempts.length > 1 ? 'failed_over' : 'success', http: blocked ? 400 : 200, cls: blocked ? 'guardrail' : null, key, model: step.target.model, tin: tin ?? estimateTokens(body.messages), tout: tout ?? estimateTokens(j.choices), estimated });
            return blocked ? fail(reply, 400, 'guardrail_blocked', 'The answer was blocked by a guardrail') : reply.send(j);
          }

          // Streaming: fail over only until the first real chunk is sent.
          // shortcut: a stream that stalls after its first token stays open until the client gives up; add an idle timeout if that shows up
          const out = await pipeStream(res, reply, (status, errBody) => a.classify(status, res.headers, errBody), () => clearTimeout(timer), scan ? outputScanner(scan) : null);
          clearTimeout(timer);
          const tokens = () => ({ tin: out.usage?.prompt_tokens ?? estimateTokens(body.messages), tout: out.usage?.completion_tokens ?? Math.ceil(out.chars / 4), estimated: !out.usage });
          if (out.blocked) { // before commit nothing was sent, so answer with a plain error
            if (guardTrace) (guardTrace as any).blocked = 'answer';
            record(200);
            await emit({ status: 'failed', http: out.committed ? 200 : 400, cls: 'guardrail', key, model: step.target.model, ...tokens() });
            return out.committed ? undefined : fail(reply, 400, 'guardrail_blocked', 'The answer was blocked by a guardrail');
          }
          if (!out.committed) {
            const err = slow ? slowErr : out.error!;
            record(err.status, err); lastErr = err;
            await onKeyError(key, step.target.model, err);
            if (err.cls === 'upstream' || err.cls === 'model') continue outer;
            continue;
          }
          record(out.error ? out.error.status : 200, out.error ?? undefined);
          if (out.error) await onKeyError(key, step.target.model, out.error);
          else await redis.hset('lat', String(key.id), String(Date.now() - t0));
          await emit({ status: out.error ? 'failed' : attempts.length > 1 ? 'failed_over' : 'success', http: 200, cls: out.error?.cls, key, model: step.target.model, ...tokens() });
          return;
        } catch (e: any) {
          clearTimeout(timer);
          // Hitting the route deadline can be the request's own doing (a huge max_tokens), so it is never counted against the key.
          const err: Classified = slow ? slowErr : e.name === 'AbortError' ? { cls: 'upstream', status: 408, message: 'timeout' } : { cls: 'provider', status: 0, message: e.message };
          record(err.status, err); lastErr = err;
          await onKeyError(key, step.target.model, err);
          if (slow) continue outer; // slow model, not a bad key
        }
      }
    }

    await emit({ status: 'failed', http: 503, cls: lastErr?.cls ?? 'route_exhausted' });
    if (reply.sent || reply.raw.headersSent) return;
    await redis.xadd('stream:events', 'MAXLEN', '~', '5000', '*', 'e', JSON.stringify({ kind: 'route_exhausted', route: route.name, cls: lastErr?.cls ?? null, timedOut: Date.now() >= deadline, at: Date.now() }));
    return fail(reply, 503, 'route_exhausted', 'No healthy upstream could serve this request. Please retry shortly.');
  });
}

/**
 * Reads an upstream SSE response. Buffers until the first real chunk; if an
 * error arrives first, nothing is sent and the caller can try another key.
 */
async function pipeStream(res: Response, reply: FastifyReply, classify: (status: number, body: any) => Classified, onCommit: () => void, scan: ReturnType<typeof outputScanner> | null) {
  const out = { committed: false, error: null as Classified | null, usage: null as any, chars: 0, blocked: false };
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const write = (s: string) => reply.raw.write(s);
  // With an output guardrail, each event is held until the next one passes the check, because a word is only
  // judged once it ends: the event holding the match is never sent, and the client gets an error event instead.
  let held: string | null = null;
  const flush = () => { if (held) write(held); held = null; };
  const send = (event: string) => {
    if (!out.committed) commit();
    if (!scan) return write(event);
    flush(); held = event;
  };
  const block = async () => {
    out.blocked = true;
    await reader.cancel().catch(() => {});
    if (out.committed) { write(`data: ${JSON.stringify({ error: { code: 'guardrail_blocked', message: 'The answer was blocked by a guardrail' } })}\n\n`); reply.raw.end(); }
    return out;
  };
  const commit = () => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Relay-Request-Id': String(reply.getHeader('X-Relay-Request-Id')) });
    out.committed = true;
    onCommit();
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const event = buf.slice(0, i + 2); buf = buf.slice(i + 2);
        const data = event.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        if (!data) { if (out.committed) write(event); continue; } // comments / keep-alives
        if (data === '[DONE]') { if (scan?.end()) return block(); flush(); }
        if (data !== '[DONE]') {
          let j: any; try { j = JSON.parse(data); } catch { j = null; }
          if (j?.error) {
            out.error = classify(Number(j.error.code) || 500, j);
            if (!out.committed) { await reader.cancel().catch(() => {}); return out; }
            flush(); write(event); break;
          }
          if (j?.usage) out.usage = j.usage;
          let d = '';
          for (const c of j?.choices ?? []) d += c.delta?.content ?? '';
          out.chars += d.length;
          if (d && scan?.push(d)) return block();
        }
        send(event);
      }
    }
    if (out.committed && !out.error && scan?.end()) return block(); // upstream ended without [DONE]
    flush();
    if (!out.committed) { // stream ended with nothing useful
      out.error = { cls: 'provider', status: 502, message: 'Empty stream from upstream' };
      return out;
    }
  } catch (e: any) {
    if (!out.committed) { out.error = { cls: 'provider', status: 0, message: e.message }; return out; }
    out.error = { cls: 'provider', status: 0, message: e.message };
    flush();
    write(`data: ${JSON.stringify({ error: { code: 'upstream_error', message: 'Upstream stream failed' } })}\n\n`);
  }
  reply.raw.end();
  return out;
}
