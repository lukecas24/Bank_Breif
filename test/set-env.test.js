import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertEnvLine } from '../scripts/set-env.js';

test('replaces existing line, preserves others', () => {
  assert.equal(upsertEnvLine('A=1\nB=2\nC=3\n', 'B', 'x'), 'A=1\nB=x\nC=3\n');
});
test('appends when missing', () => {
  assert.equal(upsertEnvLine('A=1\n', 'B', '2'), 'A=1\nB=2\n');
});
test('empty text', () => {
  assert.equal(upsertEnvLine('', 'A', '1'), 'A=1\n');
});
test('no trailing newline input', () => {
  assert.equal(upsertEnvLine('A=1', 'B', '2'), 'A=1\nB=2\n');
});
test('does not match prefix names; keeps comments', () => {
  assert.equal(upsertEnvLine('# c\nAB=1\n', 'A', '2'), '# c\nAB=1\nA=2\n');
});
test('value with $ and = is literal', () => {
  assert.equal(upsertEnvLine('A=1\n', 'A', 'scrypt$1$a=='), 'A=scrypt$1$a==\n');
});

import { pushToVercel } from '../scripts/set-env.js';

test('pushToVercel: value via stdin exactly, never in args, both targets, --force --yes', () => {
  const calls = [];
  const ok = pushToVercel('X', 'sec$ret', (args, input) => { calls.push({ args, input }); return { status: 0 }; });
  assert.equal(ok, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((c) => c.args[c.args.indexOf('--environment') + 1]), ['production', 'preview']);
  for (const c of calls) {
    assert.equal(c.input, 'sec$ret');
    assert.ok(!c.args.join(' ').includes('sec$ret'));
    assert.ok(c.args.includes('--force') && c.args.includes('--yes'));
    assert.ok(!c.args.includes('rm') && !c.args.includes('--git-branch'));
  }
});
test('pushToVercel: failure stops, never removes, never logs value', () => {
  const calls = [], logs = [];
  const ok = pushToVercel('X', 'sec$ret', (args) => { calls.push(args); return { status: 1 }; }, (m) => logs.push(m));
  assert.equal(ok, false);
  assert.equal(calls.length, 1);
  assert.ok(!calls.some((a) => a.includes('rm')));
  assert.ok(logs.length === 1 && !logs[0].includes('sec$ret') && logs[0].includes('X'));
});
