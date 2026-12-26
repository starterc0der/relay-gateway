// API process: public gateway (/v1), admin API (/api/admin), client portal (/api/portal), dashboard (static).
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fstatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, migrate } from './core.ts';
import { startCacheLoop } from './cache.ts';
import { registerGateway } from './gateway.ts';
import { registerPortal } from './portal.ts';
import { registerAuth } from './admin/auth.ts';
import { registerKeys } from './admin/keys.ts';
import { registerRoutes } from './admin/routes.ts';
import { registerClients } from './admin/clients.ts';
import { registerAnalytics } from './admin/analytics.ts';
import { registerAlerts } from './admin/alerts.ts';
import { registerSettings } from './admin/settings.ts';
import { registerPlayground } from './admin/playground.ts';
import { requireAdmin, HttpError } from './admin/util.ts';
import { checkMonitor } from './worker/alerts.ts';

await migrate();
await startCacheLoop();

const app = Fastify({ logger: { level: 'warn' }, trustProxy: config.trustProxy, bodyLimit: 4 * 1024 * 1024 });
await app.register(cookie);

app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: 'request_error', message: err.message });
  if (err.validation || err.statusCode === 400) return reply.code(400).send({ error: 'bad_request', message: err.message });
  app.log.error(err);
  return reply.code(500).send({ error: 'internal', message: 'Internal error' }); // never leak internals or key material
});

registerGateway(app);
registerPortal(app);
registerAuth(app);
await app.register(async (r) => {
  r.addHook('preHandler', requireAdmin);
  registerKeys(r); registerRoutes(r); registerClients(r); registerAnalytics(r); registerAlerts(r); registerSettings(r); registerPlayground(r, app);
});

app.get('/healthz', async () => ({ ok: true }));

// Serve the built dashboard if present (web/dist); in development Vite serves it.
const dist = fileURLToPath(new URL('../../web/dist', import.meta.url));
if (existsSync(dist)) {
  await app.register(fstatic, { root: dist });
  // Runs of slashes make react-router 6's trailing-slash regex very slow in the browser (GHSA-x8j4-g9rr-8j87): send the collapsed path instead.
  app.addHook('onRequest', async (req, reply) => {
    const [path, query] = req.url.split(/\?(.*)/s);
    if (/\/{2,}/.test(path) && !path.startsWith('/api/') && !path.startsWith('/v1/')) return reply.redirect(path.replace(/\/{2,}/g, '/') + (query ? `?${query}` : ''), 301);
  });
  app.setNotFoundHandler((req, reply) =>
    req.url.startsWith('/api/') || req.url.startsWith('/v1/') ? reply.code(404).send({ error: 'not_found' }) : reply.sendFile('index.html'));
}

setInterval(() => checkMonitor().catch((e) => console.error('monitor check', e.message)), 60_000).unref();

await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`relay api on :${config.port}`);
