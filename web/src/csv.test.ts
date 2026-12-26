import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell } from './csv.ts';

test('csv cells: formulas neutralised, numbers and plain text untouched, quoting kept', () => {
  assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell('sift-main'), 'sift-main');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell(null), '');
});
