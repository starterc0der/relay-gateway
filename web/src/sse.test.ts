import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEvents } from './sse.ts';

test('stream reader: text across chunks, keep-alives, error and the final relay event', () => {
  const a = readEvents('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"choices":[{"delta":{"content":"Hel"}}]}\n\n: keep-alive\n\ndata: {"choi');
  assert.equal(a.update.text, 'Hel');
  const b = readEvents(a.rest + 'ces":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\nevent: relay\ndata: {"status":200,"trace":{"attempts":2}}\n\n');
  assert.equal(b.update.text, 'lo');
  assert.deepEqual(b.update.relay, { status: 200, trace: { attempts: 2 } });
  assert.equal(b.rest, '');
  assert.equal(readEvents('data: {"error":{"message":"Upstream stream failed"}}\n\n').update.error, 'Upstream stream failed');
});
