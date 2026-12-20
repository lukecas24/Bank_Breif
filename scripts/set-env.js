#!/usr/bin/env node
// Usage: node scripts/set-env.js NAME
// Prompts for the value without echo and writes/replaces NAME=value in .env.
// The value is never printed. (Task 3 extends this with generated secrets.)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const name = process.argv[2];
if (!name || !/^[A-Z][A-Z0-9_]*$/.test(name)) {
  console.error('Usage: node scripts/set-env.js NAME');
  process.exit(1);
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

const value = await promptHidden(`${name}: `);
if (!value) { console.error('No value entered; .env unchanged.'); process.exit(1); }

const path = new URL('../.env', import.meta.url);
const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((l, i, a) => l !== '' || i < a.length - 1) : [];
const line = `${name}=${value}`;
const idx = lines.findIndex((l) => l.startsWith(name + '='));
if (idx >= 0) lines[idx] = line; else lines.push(line);
writeFileSync(path, lines.join('\n') + '\n', { mode: 0o600 });
console.log(`${name} saved to .env`);
