// Playground: send a test request through the live gateway as a chosen client, then show which key and model served it.
import type { FastifyInstance } from 'fastify';
import { q, redis, audit, config } from '../core.ts';
import { cache } from '../cache.ts';
import { internalToken } from '../gateway.ts';
import { bad } from './util.ts';

// a stream ends before the gateway records it, so give the record a moment to land
async function waitTrace(requestId: string) {
  for (let i = 0; i < 20; i++) {
    const t = await redis.get(`trace:${requestId}`);
    if (t) return JSON.parse(t);
    await new Promise((z) => setTimeout(z, 100));
  }
  return null;
}

export function registerPlayground(r: FastifyInstance, app: FastifyInstance) {
  r.get('/api/admin/playground', async () => {
    const clients = await q(`select c.id, c.name, c.allowed_routes, (select prefix from client_keys k where k.client_id=c.id and k.status='active' order by k.id limit 1) prefix
      from clients c where c.status='active' order by c.name`);
    return { clients: clients.filter((c) => c.prefix), routes: [...cache.routes.values()].filter((x) => x.enabled).map((x) => x.name).sort() };
  });

  r.post('/api/admin/playground', async (req, reply) => {
    const b = req.body as any;
    const clientId = Number(b.clientId), maxTokens = Number(b.max_tokens), temperature = Number(b.temperature);
    if (!Number.isInteger(clientId)) throw bad('Pick a client');
    if (typeof b.route !== 'string' || !b.route) throw bad('Pick a virtual model');
    if (typeof b.user !== 'string' || !b.user.trim()) throw bad('Write a user message');
    if (b.user.length > 20000 || String(b.system ?? '').length > 20000) throw bad('Messages are limited to 20,000 characters');
    if (!(Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 32768)) throw bad('Max tokens must be 1-32768');
    if (!(temperature >= 0 && temperature <= 2)) throw bad('Temperature must be 0-2');
    const messages = [...(b.system?.trim() ? [{ role: 'system', content: b.system }] : []), { role: 'user', content: b.user }];

    const headers = { 'content-type': 'application/json', 'x-relay-internal': internalToken, 'x-relay-client': String(clientId) };
    const payload = { model: b.route, messages, max_tokens: maxTokens, temperature, stream: b.stream === true };
    await audit(req.admin!.email, 'Sent playground request', `${b.route} as client ${clientId}`);

    if (payload.stream) {
      // a real loopback request (inject would buffer), relayed to the browser chunk by chunk; the internal token stays on this machine
      const ctrl = new AbortController();
      reply.raw.on('close', () => ctrl.abort()); // the viewer left: stop the upstream request too
      const up = await fetch(`http://127.0.0.1:${config.port}/v1/chat/completions`, { method: 'POST', headers, body: JSON.stringify(payload), signal: ctrl.signal });
      const requestId = up.headers.get('x-relay-request-id') ?? '';
      if (!String(up.headers.get('content-type')).includes('text/event-stream')) { // failed before streaming: plain JSON error
        const j: any = await up.json().catch(() => ({}));
        return { status: up.status, requestId, text: '', error: j.error?.message ?? null, trace: await waitTrace(requestId) };
      }
      reply.hijack();
      reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Relay-Request-Id': requestId });
      try { for await (const chunk of up.body as any) reply.raw.write(chunk); } catch { /* viewer left or upstream dropped */ }
      if (!reply.raw.destroyed) reply.raw.write(`event: relay\ndata: ${JSON.stringify({ status: up.status, requestId, trace: await waitTrace(requestId) })}\n\n`);
      reply.raw.end();
      return reply;
    }

    const res = await app.inject({ method: 'POST', url: '/v1/chat/completions', headers, payload });
    const requestId = String(res.headers['x-relay-request-id'] ?? '');
    const j: any = res.json();
    return { status: res.statusCode, requestId, text: j.choices?.[0]?.message?.content ?? '', error: j.error?.message ?? null, trace: await waitTrace(requestId) };
  });
}
