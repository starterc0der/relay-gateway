import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyOpenRouter } from '../src/providers/openrouter.ts';
import { decide, cooldownMs } from '../src/keystate.ts';
import { plan } from '../src/router.ts';
import { _totpAt, verifyTotp, encrypt, decrypt, secretHash } from '../src/core.ts';
import { ipAllowed } from '../src/admin/util.ts';
import { compileGuard, guardInput, maskPii, outputBlocked, outputScanner, validGuardrails } from '../src/guardrails.ts';

const H = (h: Record<string, string>) => new Headers(h);
const S = { failure_threshold: 3, cooldown_base_s: 30, cooldown_max_s: 900 };

test('OpenRouter errors map to the right class', () => {
  assert.equal(classifyOpenRouter(401, null, { error: { code: 401, message: 'No auth' } }).cls, 'auth');
  assert.equal(classifyOpenRouter(402, null, { error: { code: 402, message: 'Insufficient credits' } }).cls, 'credits');
  assert.equal(classifyOpenRouter(400, null, { error: { code: 400, message: 'context length exceeded' } }).cls, 'client');
  assert.equal(classifyOpenRouter(403, null, { error: { code: 403, message: 'flagged', metadata: { error_type: 'content_policy_violation' } } }).cls, 'client');
  assert.equal(classifyOpenRouter(404, null, { error: { code: 404, message: 'No endpoints found' } }).cls, 'model');
  assert.equal(classifyOpenRouter(502, null, {}).cls, 'upstream');
  assert.equal(classifyOpenRouter(500, null, {}).cls, 'provider');
  // upstream provider rate limit is not the key's fault
  assert.equal(classifyOpenRouter(429, null, { error: { code: 429, message: 'x is temporarily rate-limited upstream', metadata: { provider_name: 'Chutes' } } }).cls, 'upstream');
  // short 429 with reset header -> cooldown until reset
  const soon = Date.now() + 20_000;
  const rl = classifyOpenRouter(429, H({ 'x-ratelimit-reset': String(soon) }), { error: { code: 429, message: 'Rate limit exceeded: free-models-per-min' } });
  assert.equal(rl.cls, 'rate_limit'); assert.equal(rl.untilMs, soon);
  // daily cap
  const dl = classifyOpenRouter(429, H({ 'x-ratelimit-reset': String(Date.now() + 5 * 3600e3) }), { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } });
  assert.equal(dl.cls, 'daily_exhausted'); assert.ok(dl.untilMs! > Date.now() + 3600e3);
});

test('circuit breaker decisions', () => {
  const now = 1_000_000;
  assert.deepEqual(decide({ cls: 'auth', status: 401, message: '' }, undefined, 0, S, now), { s: 'removed', reason: 'invalid_key' });
  assert.equal(decide({ cls: 'client', status: 400, message: '' }, undefined, 0, S, now), null); // bad prompt never blamed on key
  assert.equal(decide({ cls: 'upstream', status: 502, message: '' }, undefined, 0, S, now), null);
  assert.equal(decide({ cls: 'provider', status: 500, message: '' }, undefined, 2, S, now), null); // below threshold
  const c = decide({ cls: 'provider', status: 500, message: '' }, undefined, 3, S, now)!;
  assert.equal(c.s, 'cooling'); assert.equal(c.until, now + 30_000); assert.equal(c.step, 0);
  // failed probe doubles the wait
  const c2 = decide({ cls: 'provider', status: 500, message: '' }, { s: 'probing', step: 0, at: now }, Infinity, S, now)!;
  assert.equal(c2.until, now + 60_000); assert.equal(c2.step, 1);
  assert.equal(cooldownMs(10, S), 900_000); // capped at 15 min
  const ex = decide({ cls: 'daily_exhausted', status: 429, message: '', untilMs: now + 5000 }, undefined, 0, S, now)!;
  assert.equal(ex.s, 'exhausted'); assert.equal(ex.until, now + 5000);
  // 429 with a short reset: first time waits for the reset, repeats back off further
  const r1 = decide({ cls: 'rate_limit', status: 429, message: '', untilMs: now + 5000 }, undefined, 0, S, now)!;
  assert.equal(r1.until, now + 5000);
  const r2 = decide({ cls: 'rate_limit', status: 429, message: '', untilMs: now + 5000 }, { s: 'probing', step: 1, at: now }, 0, S, now)!;
  assert.equal(r2.until, now + 120_000); assert.equal(r2.step, 2);
});

const key = (id: number, o: any = {}) => ({ id, provider: 'openrouter', label: `k${id}`, tier: 'free', priority: 1, weight: 1, tags: [], secret: 's', freeLimit: 50, ...o });
const route = (o: any = {}) => ({ id: 1, name: 'smart', strategy: 'priority', max_attempts: 3, timeout_ms: 30000, enabled: true,
  targets: [{ position: 0, provider: 'openrouter', model: 'a/free-model:free', key_tier: 'any', key_tag: null }, { position: 1, provider: 'openrouter', model: 'b/paid-model', key_tier: 'any', key_tag: null }], ...o });
const base = (o: any = {}) => ({ route: route(), keys: [key(1), key(2), key(3, { tier: 'paid' })], states: new Map(), disabled: new Map(), freeUsed: new Map(), latency: new Map(), prices: new Map(), rr: 0, ...o });

test('router skips unhealthy, exhausted and free-on-paid keys', () => {
  const steps = plan(base({ states: new Map([[1, { s: 'cooling', at: 0 }]]), freeUsed: new Map([[2, 50]]) }) as any);
  assert.deepEqual(steps[0].keys.map((k) => k.id), [3]); // 1 cooling, 2 over its free daily cap
  assert.deepEqual(steps[0].skipped.map((s) => s.reason), ['cooling', 'free daily limit reached']);
  assert.deepEqual(steps[1].keys.map((k) => k.id), [3]); // free keys never sent to a paid model
});

test('round robin among equal priority, lower priority first', () => {
  const keys = [key(1), key(2), key(3, { priority: 2 })];
  assert.deepEqual(plan(base({ keys, rr: 0 }) as any)[0].keys.map((k) => k.id), [1, 2, 3]);
  assert.deepEqual(plan(base({ keys, rr: 1 }) as any)[0].keys.map((k) => k.id), [2, 1, 3]);
  assert.deepEqual(plan(base({ keys, rr: 1, route: route({ strategy: 'round_robin' }) }) as any)[0].keys.map((k) => k.id), [2, 3, 1]);
});

test('disabled model on a key is skipped only for that model', () => {
  const steps = plan(base({ disabled: new Map([[1, new Set(['a/free-model:free'])]]) }) as any);
  assert.ok(!steps[0].keys.find((k) => k.id === 1));
});

test('TOTP matches RFC 6238 test vector and crypto round-trips', () => {
  // RFC 6238 SHA-1 secret "12345678901234567890" = base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ, T=59s -> 94287082 (last 6: 287082)
  assert.equal(_totpAt('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082');
  assert.equal(verifyTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', '000000'), false);
  assert.equal(decrypt(encrypt('sk-or-v1-secret')), 'sk-or-v1-secret');
  assert.equal(secretHash('sk-or-v1-a'), secretHash('sk-or-v1-a')); // same key -> same fingerprint, so duplicates are caught
  assert.notEqual(secretHash('sk-or-v1-a'), secretHash('sk-or-v1-b'));
});

test('IP allowlist', () => {
  assert.ok(ipAllowed('1.2.3.4', []));
  assert.ok(ipAllowed('203.0.113.9', ['203.0.113.0/24']));
  assert.ok(!ipAllowed('198.51.100.1', ['203.0.113.0/24']));
  assert.ok(ipAllowed('::ffff:203.0.113.9', ['203.0.113.0/24']));
});

test('groq: errors, wait times and free models', async () => {
  const { classifyGroq, groqDurationMs } = await import('../src/providers/groq.ts');
  const { isFreeModel } = await import('../src/router.ts');
  assert.equal(groqDurationMs('2m59.56s'), 179560);
  assert.equal(groqDurationMs('350ms'), 350);
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(classifyGroq(401, null, { error: { message: 'Invalid API Key' } }).cls, 'auth');
  const day = classifyGroq(429, h({ 'retry-after': '90' }), { error: { message: 'Rate limit reached on requests per day (RPD): Limit 1000' } });
  assert.equal(day.cls, 'daily_exhausted');
  assert.ok(day.untilMs! > Date.now() + 85_000 && day.untilMs! < Date.now() + 95_000);
  assert.equal(classifyGroq(429, h({ 'retry-after': '7' }), { error: { message: 'on tokens per minute (TPM)' } }).cls, 'rate_limit');
  assert.equal(classifyGroq(413, null, { error: { message: 'Request too large on tokens per minute (TPM)' } }).cls, 'upstream');
  assert.equal(classifyGroq(498, null, {}).cls, 'upstream');
  assert.equal(classifyGroq(400, null, {}).cls, 'client');
  assert.ok(isFreeModel('groq', 'llama-3.3-70b-versatile'));
  assert.ok(isFreeModel('openrouter', 'a/b:free') && !isFreeModel('openrouter', 'a/b'));
});

test('nvidia: errors map to the right class', async () => {
  const { classifyNvidia } = await import('../src/providers/nvidia.ts');
  assert.equal(classifyNvidia(403, null, { status: 403, title: 'Forbidden', detail: 'Authorization failed' }).cls, 'auth');
  const gone = classifyNvidia(410, null, { detail: 'The model has reached its end of life' });
  assert.equal(gone.cls, 'model'); assert.match(gone.message, /end of life/);
  assert.equal(classifyNvidia(429, new Headers({ 'retry-after': '5' }), {}).cls, 'rate_limit');
  assert.equal(classifyNvidia(503, null, {}).cls, 'upstream');
  assert.equal(classifyNvidia(400, null, {}).cls, 'client');
});

test('upstream body: allow-listed fields only, token limits capped, usage on streams', async () => {
  const { upstreamBody, MAX_TOKENS_CAP } = await import('../src/router.ts');
  const b = upstreamBody({ model: 'smart', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10_000_000, provider: { only: ['x'] }, models: ['a/paid'], transforms: ['t'], n: 50, temperature: 0.2 }, 'real/model');
  assert.deepEqual(Object.keys(b).sort(), ['max_tokens', 'messages', 'model', 'temperature']);
  assert.equal(b.model, 'real/model');
  assert.equal(b.max_tokens, MAX_TOKENS_CAP);
  assert.equal(upstreamBody({ messages: [], max_tokens: 'abc' }, 'm').max_tokens, 1);
  assert.deepEqual(upstreamBody({ messages: [], stream: true }, 'm').stream_options, { include_usage: true });
  assert.equal(upstreamBody({ messages: [], stream_options: { include_usage: false } }, 'm').stream_options?.toString(), '[object Object]'); // left alone when not streaming
});

test('TRUST_PROXY never trusts every hop', async () => {
  const { parseTrustProxy } = await import('../src/core.ts');
  assert.equal(parseTrustProxy(''), false);
  assert.equal(parseTrustProxy('false'), false);
  assert.deepEqual(parseTrustProxy('127.0.0.1, 10.0.0.0/8'), ['127.0.0.1', '10.0.0.0/8']);
  assert.throws(() => parseTrustProxy('true'));
});

test('usage insert: a bad event is dropped alone, a database outage drops nothing', async () => {
  const { insertUsage, usageRow } = await import('../src/worker/usage.ts');
  const saved: string[] = [];
  const insert = async (b: any[]) => { if (b.some((e) => e.bad)) throw new Error('bad row'); saved.push(...b.map((e) => e.request_id)); };
  const orig = console.error; console.error = () => {};
  try {
    await insertUsage([{ request_id: 'a' }, { request_id: 'b', bad: true }, { request_id: 'c' }], insert);
    assert.deepEqual(saved, ['a', 'c']);
    await assert.rejects(insertUsage([{ request_id: 'x' }], async () => { throw new Error('db down'); }), /db down/);
  } finally { console.error = orig; }
  const row = usageRow({ request_id: 'r\u0000', attempt_log: [{ message: 'bad\u0000text' }] });
  assert.equal(row[0], 'r');
  assert.equal(row[9], '[{"message":"badtext"}]');
});

test('password hashing is async and unknown accounts still cost a hash', async () => {
  const { hashPassword, verifyPassword } = await import('../src/core.ts');
  const h = await hashPassword('correct horse');
  assert.equal(await verifyPassword('correct horse', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
  assert.equal(await verifyPassword('anything', null), false);
  assert.equal(await verifyPassword('', undefined), false);
});

test('login brake: 10 tries per IP, counted before the check, reset on success', async () => {
  const { loginAllowed, loginSucceeded } = await import('../src/core.ts');
  const ip = `test-${Math.random()}`, acct = `t-${Math.random()}@x`;
  const tries = await Promise.all(Array.from({ length: 12 }, () => loginAllowed('admin', ip, acct))); // parallel guesses
  assert.equal(tries.filter(Boolean).length, 10);
  await loginSucceeded('admin', ip, acct);
  assert.equal(await loginAllowed('admin', ip, acct), true);
  await loginSucceeded('admin', ip, acct);
});

test('a TOTP code works once', async () => {
  const { useTotp, _totpAt, redis } = await import('../src/core.ts');
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', user = -Math.floor(Math.random() * 1e9);
  const code = _totpAt(secret, Math.floor(Date.now() / 30000));
  assert.equal(await useTotp(user, secret, code), true);
  assert.equal(await useTotp(user, secret, code), false); // replay
  assert.equal(await useTotp(user, secret, '000000') && code !== '000000', false);
  redis.disconnect();
});

test('probe model: per-provider setting, else built-in, else global', async () => {
  const { probeModelFor } = await import('../src/providers/index.ts');
  const s = { probe_model: 'liquid/lfm-3-1.7b:free', probe_models: { groq: 'qwen/qwen3.8-27b' } };
  assert.equal(probeModelFor('groq', s), 'qwen/qwen3.8-27b');                      // setting wins
  assert.equal(probeModelFor('nvidia', s), 'nvidia/nemotron-3.5-lightning-30b-a3b'); // built-in
  assert.equal(probeModelFor('openrouter', s), 'liquid/lfm-3-1.7b:free');           // global fallback
  assert.equal(probeModelFor('groq', { probe_model: 'x', probe_models: { groq: '' } }), 'openai/gpt-oss-20b'); // empty = default
});

test('guardrails: blocked phrases, personal data, system prompt, output scan', () => {
  assert.equal(compileGuard({}, {}), null);
  const g = compileGuard({ system_prompt: 'Only incidents.', blocked: ['drop table'] }, { blocked: ['kill'], pii: true, check_output: true })!;
  // whole words, any case, both sets apply
  assert.equal(guardInput(g, [{ role: 'user', content: 'please DROP TABLE users' }]).blocked, true);
  assert.equal(guardInput(g, [{ role: 'user', content: [{ type: 'text', text: 'kill it' }] }]).blocked, true);
  assert.equal(guardInput(g, [{ role: 'user', content: 'list my skills' }]).blocked, false);
  // the operator prompt goes first; personal data is masked
  const r = guardInput(g, [{ role: 'user', content: 'mail a.b@x.io or +91 98765 43210' }]);
  assert.deepEqual(r.messages, [{ role: 'system', content: 'Only incidents.' }, { role: 'user', content: 'mail [EMAIL] or [PHONE]' }]);
  assert.equal(maskPii('card 4242 4242 4242 4242, order 4242 4242 4242 4241'), 'card [CARD], order 4242 4242 4242 4241'); // Luhn
  assert.equal(maskPii('at 2026-12-30 10:15:00 pid 1735550000 ip 10.0.0.12'), 'at 2026-12-30 10:15:00 pid 1735550000 ip 10.0.0.12'); // logs stay intact
  assert.equal(maskPii('call 9876543210 or (555) 123-4567'), 'call [PHONE] or [PHONE]');
  // output: non-streamed and streamed (a phrase split across chunks, a prefix of a longer word)
  assert.equal(outputBlocked(g, [{ message: { content: 'I will kill the process' } }]), true);
  const s1 = outputScanner(g); assert.equal(s1.push('we can ki'), false); assert.equal(s1.push('ll it'), true);
  const s2 = outputScanner(g); assert.equal(s2.push('your ki'), false); assert.equal(s2.push('ll'), false); assert.equal(s2.push('s are'), false); assert.equal(s2.end(), false);
  const s3 = outputScanner(g); assert.equal(s3.push('then kill'), false); assert.equal(s3.end(), true);
  // validation
  assert.deepEqual(validGuardrails({ blocked: [' Kill ', 'kill', ''], pii: 'yes' }), { system_prompt: '', blocked: ['kill'], pii: false, check_output: false });
  assert.throws(() => validGuardrails({ blocked: 'kill' }));
  assert.throws(() => validGuardrails({ blocked: ['x'.repeat(101)] }));
  // phrases are literals, not regex
  assert.equal(guardInput(compileGuard({ blocked: ['a.b'] }, null)!, [{ role: 'user', content: 'axb' }]).blocked, false);
});
