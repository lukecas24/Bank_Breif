import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/leak-scan.js', import.meta.url));
// Built from parts so this file itself never contains a match for the scanner's regexes.
const FAKE_TOKEN = 'access-' + 'sandbox-00000000-0000-0000-0000-000000000000';
const FAKE_SECRET = 'plaid-secret-' + 'abcdef123456';
const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

async function repo(files) {
  const dir = await mkdtemp(join(tmpdir(), 'leakscan-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, env: GIT_ENV, stdio: 'ignore' });
  git('init', '-q');
  for (const [name, body] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), body);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  await writeFile(join(dir, 'fake.env'), `PLAID_SECRET="${FAKE_SECRET}"\nPLAID_CLIENT_ID=short\nPLAID_ENV=sandbox\n`);
  return dir;
}
const run = (dir, extra = []) => spawnSync('node', [SCRIPT, '--root', dir, '--env', join(dir, 'fake.env'), ...extra], { encoding: 'utf8' });

test('fake access token in a served file and in history -> exit 1, locations only', async () => {
  const dir = await repo({ 'app.js': `const t = '${FAKE_TOKEN}';\n` });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /pattern #7 \(plaid-access-token\): 2/);
    assert.match(r.stdout, /app\.js:1/);
    assert.ok(!r.stdout.includes(FAKE_TOKEN) && !r.stdout.includes('00000000'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('env secret in a private path hits history only; short and unset values are skipped', async () => {
  const dir = await repo({ 'lib/x.js': `// ${FAKE_SECRET}\n` });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /pattern #1 \(PLAID_SECRET\): 1\n\s+commit [0-9a-f]+ lib\/x\.js:1/);
    assert.ok(!r.stdout.includes(FAKE_SECRET));
    assert.match(r.stdout, /pattern #2 \(PLAID_CLIENT_ID\): value shorter than 8 characters, skipped/);
    assert.match(r.stdout, /pattern #3 \(SUPABASE_SECRET_KEY\): not set, skipped/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('clean repo, responses and logs -> exit 0; v1 look-alikes do not hit', async () => {
  const dir = await repo({ 'a.js': "const v = 'v1'; assert(!s.startsWith('v1:'));\n" });
  try {
    await mkdir(join(dir, 'resp'));
    await writeFile(join(dir, 'resp', 'a.json'), '{"ok":true}\n');
    await writeFile(join(dir, 'logs.txt'), 'GET /api/data 200\n');
    const r = run(dir, ['--responses', join(dir, 'resp'), '--logs', join(dir, 'logs.txt')]);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /RESULT: clean/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('real encrypted-token format and a leaking response file/log are caught', async () => {
  const enc = ['v1', 'A'.repeat(16), 'B'.repeat(22) + '==', 'Q2lwaGVy'].join(':');
  const dir = await repo({ 'a.js': 'x\n' });
  try {
    await mkdir(join(dir, 'resp'));
    await writeFile(join(dir, 'resp', 'a.json'), `{"t":"${enc}"}\n`);
    await writeFile(join(dir, 'logs.txt'), `ok\n${FAKE_SECRET}\n`);
    const r = run(dir, ['--responses', join(dir, 'resp'), '--logs', join(dir, 'logs.txt')]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /pattern #8 \(encrypted-token regex\): 1\n\s+responses:a\.json:1/);
    assert.match(r.stdout, /pattern #1 \(PLAID_SECRET\): 1\n\s+logs:logs\.txt:2/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('short placeholder access-sandbox-abc does not hit', async () => {
  const dir = await repo({ 'a.js': "const t = 'access-' + '';\n// access-sandbox-abc and access-sandbox-0000-\n" });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /pattern #7 \(plaid-access-token\): 0/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('--root that is not a git repo -> exit 2, "RESULT: scan failed", no content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'leakscan-nogit-'));
  try {
    await writeFile(join(dir, 'fake.env'), `PLAID_SECRET="${FAKE_SECRET}"\n`);
    const r = run(dir);
    assert.equal(r.status, 2);
    assert.equal(r.stdout.trim(), 'RESULT: scan failed');
    assert.ok(!/clean/.test(r.stdout + r.stderr));
    assert.ok(!(r.stdout + r.stderr).includes(FAKE_SECRET));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('git log failing part-way (missing object) -> exit 2, never "clean"', async () => {
  const dir = await repo({ 'a.js': 'x\n' });
  try {
    // Remove the blob for a.js: ls-files still works (index), git log -p fails.
    const blob = execFileSync('git', ['rev-parse', 'HEAD:a.js'], { cwd: dir }).toString().trim();
    await rm(join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    const r = run(dir);
    assert.equal(r.status, 2, r.stdout);
    assert.equal(r.stdout.trim(), 'RESULT: scan failed');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('parseEnv: quotes, export, CRLF and trailing comments', async () => {
  const { parseEnv } = await import('../scripts/leak-scan.js');
  const env = parseEnv([
    'A="v" # comment',
    "B='single' # c",
    'export C=plain',
    'D=bare # note',
    'E="has # inside"',
    'F="no comment"',
    '# whole-line comment',
    'G=x#notacomment',
    'H= spaced ',
  ].join('\r\n'));
  assert.deepEqual(env, { A: 'v', B: 'single', C: 'plain', D: 'bare', E: 'has # inside', F: 'no comment', G: 'x#notacomment', H: 'spaced' });
});
