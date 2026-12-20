#!/usr/bin/env node
// Usage: node scripts/set-env.js NAME [--hash] [--generate] [--local-only]
//   (default)     prompt for the value without echo
//   --generate    use 32 random bytes (base64) instead of prompting
//   --hash        store hashPassword(input) (scrypt) instead of the raw input
//   --local-only  write .env only; skip `vercel env add`
// Writes NAME=value into .env (mode 0600) and pipes the value via stdin to
// `npx vercel env add NAME production|preview`. The value is never printed
// and never passed as a command-line argument.
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../lib/session.js';

export function upsertEnvLine(text, name, value) {
  const lines = String(text).split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const line = `${name}=${value}`;
  const idx = lines.findIndex((l) => l.startsWith(name + '='));
  if (idx >= 0) lines[idx] = line; else lines.push(line);
  return lines.join('\n') + '\n';
}

function promptHidden(label) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(label);
    if (!stdin.isTTY) {
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (d) => (buf += d));
      stdin.on('end', () => resolve(buf.split('\n')[0].trim()));
      return;
    }
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n' || c === '\u0004') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          return resolve(value.trim());
        }
        if (c === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (c === '\u007f') value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on('data', onData);
  });
}


function vercel(args, input) {
  return spawnSync('npx', ['vercel', ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
}

function pushToVercel(name, value) {
  for (const target of ['production', 'preview']) {
    // Remove first if it exists (ignore failure when it does not).
    vercel(['env', 'rm', name, target, '--yes']);
    const r = vercel(['env', 'add', name, target], value + '\n');
    if (r.status !== 0) {
      // Never echo output: it could contain the value. Show only the exit status.
      console.error(`vercel env add ${name} ${target} failed (exit ${r.status}). Run "npx vercel login" and "npx vercel link" first.`);
      process.exit(1);
    }
    console.log(`${name} set in Vercel ${target}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith('--')));
  const name = args.find((a) => !a.startsWith('--'));
  if (!name || !/^[A-Z][A-Z0-9_]*$/.test(name)) {
    console.error('Usage: node scripts/set-env.js NAME [--hash] [--generate] [--local-only]');
    process.exit(1);
  }
  let value = flags.has('--generate') ? randomBytes(32).toString('base64') : await promptHidden(`${name}: `);
  if (!value) { console.error('No value entered; nothing changed.'); process.exit(1); }
  if (flags.has('--hash')) value = hashPassword(value);

  const path = new URL('../.env', import.meta.url);
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  writeFileSync(path, upsertEnvLine(text, name, value), { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log(`${name} saved to .env`);

  if (!flags.has('--local-only')) pushToVercel(name, value);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
