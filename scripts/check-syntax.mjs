#!/usr/bin/env node
// Syntax-check every JavaScript module in the repository (excluding dependency/runtime folders).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['.git', 'node_modules', 'runtime', '.demo-runtime', 'coverage']);
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(mjs|js)$/.test(entry.name) && !full.endsWith(path.join('scripts', 'check-syntax.mjs'))) files.push(full);
  }
}
walk(ROOT);
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    console.error(`SYNTAX FAIL: ${path.relative(ROOT, file)}\n${result.stderr || result.stdout}`);
  }
}
console.log(`Syntax check: ${files.length - failed}/${files.length} files OK`);
process.exit(failed ? 1 : 0);
