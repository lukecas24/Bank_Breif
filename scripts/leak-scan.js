#!/usr/bin/env node
// Usage: node scripts/leak-scan.js [--responses dir] [--logs file] [--env file] [--root dir]
// Scans for secrets/tokens in: (1) every tracked file the middleware would serve to a signed-in
// user, (2) `git log -p --all` (streamed), (3) saved response bodies, (4) a logs file.
// Prints `pattern #n (<name>): <hits>` and hit LOCATIONS only (never a value, never context).
// Exit 1 on any hit, 0 when clean, 2 when the scan failed (RESULT: scan failed).
//   --env file   env file to read secrets from (default <root>/.env)
//   --root dir   git repo to scan (default: this repo)
// No files are excluded from any scan.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decide } from '../lib/gate.js';

const SELF_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAMES = ['PLAID_SECRET', 'PLAID_CLIENT_ID', 'SUPABASE_SECRET_KEY', 'SESSION_SECRET', 'TOKEN_ENC_KEY', 'CRON_SECRET'];
// Encrypted-token format from lib/crypto.js is v1:iv:tag:ct, base64 parts. iv = 12 bytes
// (16 chars, no padding), tag = 16 bytes (22 chars + '=='), ct = at least 1 byte (>= 2 chars).
// (Pattern 7 is the real Plaid shape: access-<env>-<uuid>.) The brief's looser /v1:[A-Za-z0-9+/=]+:/ would also match any "v1:" followed by a short
// base64-ish word and a colon, so it is tightened to the real segment lengths.
const REGEXES = [
  ['plaid-access-token', /access-(sandbox|production)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/],
  ['encrypted-token regex', /v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{2,}={0,2}/],
];

export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2];
    // Quoted value, optionally followed by a comment: KEY="v" # note -> v
    const q = v.match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
    if (q) v = q[2];
    else v = v.replace(/\s+#.*$/, '').trim();
    out[m[1]] = v;
  }
  return out;
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (['--responses', '--logs', '--env', '--root'].includes(a)) o[a.slice(2)] = argv[++i];
  }
  return o;
}

// A partial scan must never print "clean": any failure (not a git repo, git log exiting
// non-zero, unreadable file) exits 2 with RESULT: scan failed and no content.
function scanFailed() {
  console.log('RESULT: scan failed');
  process.exit(2);
}

async function main() {
  const opts = args(process.argv.slice(2));
  const root = path.resolve(opts.root || SELF_ROOT);
  const envFile = opts.env ? path.resolve(opts.env) : path.join(root, '.env');
  const env = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};

  // patterns: [{ n, name, test(line) }]
  const patterns = [];
  const notes = [];
  NAMES.forEach((name, i) => {
    const n = i + 1, v = env[name];
    if (!v) { notes.push(`pattern #${n} (${name}): not set, skipped`); patterns.push(null); return; }
    if (v.length < 8) { notes.push(`pattern #${n} (${name}): value shorter than 8 characters, skipped`); patterns.push(null); return; }
    patterns.push({ n, name, test: (s) => s.includes(v) });
  });
  REGEXES.forEach(([name, re], j) => {
    const n = NAMES.length + j + 1;
    patterns.push({ n, name, test: (s) => re.test(s) });
  });

  const hits = new Map(); // n -> [location]
  for (const p of patterns) if (p) hits.set(p.n, []);
  const counts = { served: 0, history: 0, responses: 0, logs: 0 };
  function check(line, loc) {
    for (const p of patterns) if (p && p.test(line)) hits.get(p.n).push(loc);
  }
  function scanText(text, label) {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) check(lines[i], `${label}:${i + 1}`);
  }

  // 1. served files: tracked files the gate would allow for a signed-in user. A valid cookie and
  // a matching cron bearer make decide() answer "allow" for everything it does not deny outright.
  function servedFiles() {
    const out = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z'], { cwd: root, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8');
    const secret = 'x';
    return out.split('\0').filter(Boolean).filter((f) => {
      const r = decide({ pathname: '/' + f, cookie: 'c', authorization: 'Bearer ' + secret, cronSecret: secret, now: 0, verify: () => true });
      return r.action === 'allow';
    });
  }
  const served = servedFiles(); // throws (-> scan failed) when root is not a git repo
  for (const f of served) {
    const full = path.join(root, f);
    let st; try { st = statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    scanText(readFileSync(full).toString('latin1'), f);
    counts.served++;
  }

  // 3/4. responses dir and logs file
  function walk(dir) {
    const r = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) r.push(...walk(p)); else if (e.isFile()) r.push(p);
    }
    return r;
  }
  if (opts.responses) for (const f of walk(path.resolve(opts.responses))) { scanText(readFileSync(f).toString('latin1'), 'responses:' + path.relative(opts.responses, f)); counts.responses++; }
  if (opts.logs) { scanText(readFileSync(opts.logs).toString('latin1'), 'logs:' + path.basename(opts.logs)); counts.logs++; }

  // 2. history, streamed. Location = short commit + file + line in the new version of the hunk.
  function scanHistory() {
    return new Promise((resolve, reject) => {
      const child = spawn('git', ['-c', 'core.quotepath=false', 'log', '-p', '--all', '--no-color', '--no-ext-diff'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
      // stderr is collected only to detect failure; it is never printed (it could quote content).
      let stderr = '';
      child.stderr.on('data', (d) => { if (stderr.length < 4096) stderr += d; });
      const exited = new Promise((res) => child.on('close', (code, signal) => res({ code, signal })));
      const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      const lines = new Promise((res) => rl.on('close', res));
      let commit = '', file = '', ln = 0, inHunk = false;
      rl.on('line', (line) => {
        if (!inHunk || !/^[ +\-\\]/.test(line)) {
          inHunk = false;
          let m;
          if ((m = line.match(/^commit ([0-9a-f]{40})/))) { commit = m[1].slice(0, 10); counts.history++; file = ''; return; }
          if ((m = line.match(/^\+\+\+ (?:b\/)?(.*)$/))) { file = m[1]; return; }
          if ((m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)/))) { ln = Number(m[1]); inHunk = true; return; }
          check(line, `commit ${commit} header`);
          return;
        }
        if (line[0] === '-') { check(line, `commit ${commit} ${file} (removed line)`); return; }
        if (line[0] === '\\') return;
        check(line, `commit ${commit} ${file}:${ln}`);
        ln++;
      });
      child.on('error', reject);
      Promise.all([exited, lines]).then(([{ code, signal }]) => {
        if (code !== 0 || signal) reject(new Error('git log failed'));
        else resolve();
      });
    });
  }
  await scanHistory();

  for (const note of notes) console.log(note);
  let total = 0;
  for (const p of patterns) {
    if (!p) continue;
    const h = hits.get(p.n);
    total += h.length;
    console.log(`pattern #${p.n} (${p.name}): ${h.length}`);
    for (const loc of h.slice(0, 50)) console.log(`  ${loc}`);
    if (h.length > 50) console.log(`  ... ${h.length - 50} more`);
  }
  console.log(`scanned: ${counts.served} served files, ${counts.history} commits, ${counts.responses} response files, ${counts.logs} log files; exclusions: none`);
  console.log(total ? `RESULT: ${total} hit(s)` : 'RESULT: clean');
  process.exit(total ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(scanFailed);
}
