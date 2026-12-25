import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMd, inline } from './markdown.ts';

test('inline: bold, italic, code, safe links, snake_case untouched', () => {
  assert.deepEqual(inline('a **b** `c` *d*'), [{ t: 'text', v: 'a ' }, { t: 'b', v: 'b' }, { t: 'text', v: ' ' }, { t: 'code', v: 'c' }, { t: 'text', v: ' ' }, { t: 'i', v: 'd' }]);
  assert.deepEqual(inline('[docs](https://x.dev)'), [{ t: 'a', v: 'docs', href: 'https://x.dev' }]);
  assert.deepEqual(inline('[x](javascript:alert(1))'), [{ t: 'text', v: '[x](javascript:alert(1)' }, { t: 'text', v: ')' }]);
  assert.deepEqual(inline('call max_retry_count now'), [{ t: 'text', v: 'call max_retry_count now' }]);
});

test('blocks: headings, lists, code fences, paragraphs', () => {
  const md = '# Title\n\n- one\n- **two**\n\n1. first\n2. second\n\n```python\nprint("hi")\n```\nplain line\nnext line';
  const b = parseMd(md);
  assert.deepEqual(b.map((x) => x.t), ['h', 'ul', 'ol', 'code', 'p']);
  assert.deepEqual(b[3], { t: 'code', lang: 'python', v: 'print("hi")' });
  assert.equal((b[1] as any).items.length, 2);
  assert.equal((b[4] as any).lines.length, 2);
});

test('raw HTML stays text', () => {
  const b = parseMd('<script>alert(1)</script>');
  assert.deepEqual(b, [{ t: 'p', lines: [[{ t: 'text', v: '<script>alert(1)</script>' }]] }]);
});

test('tables and divider lines', () => {
  const b = parseMd('| Situation | Command |\n|---|---|\n| update branch | `git rebase` |\n| share history | git merge |\n\n---\nafter');
  assert.deepEqual(b.map((x) => x.t), ['table', 'hr', 'p']);
  const t = b[0] as any;
  assert.equal(t.head.length, 2); assert.equal(t.rows.length, 2);
  assert.deepEqual(t.rows[0][1], [{ t: 'code', v: 'git rebase' }]);
  assert.deepEqual(parseMd('a | b').map((x) => x.t), ['p']); // a lone pipe is not a table
});
