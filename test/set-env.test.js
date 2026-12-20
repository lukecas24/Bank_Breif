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
