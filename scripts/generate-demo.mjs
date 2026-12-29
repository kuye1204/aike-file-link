#!/usr/bin/env node
// Generate deterministic synthetic demo files for demos and tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateSyntheticWorkspace, summarizeManifest } from '../src/core/synthetic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}
const base = path.join(ROOT, '.demo-runtime');
fs.mkdirSync(base, { recursive: true });
const out = path.resolve(arg('--out') || fs.mkdtempSync(path.join(base, 'generated-')));
const manifest = path.resolve(arg('--manifest', path.join(out, 'manifest.json')));
const parts = Number(arg('--parts', '6')) || 6;
const prefix = arg('--prefix', 'DEMO');
const seed = arg('--seed', 'aike-file-link-demo');
const result = generateSyntheticWorkspace(out, { parts, prefix, seed, manifestFile: manifest });
const summary = summarizeManifest(result);
console.log(`Generated synthetic workspace: ${summary.files} files -> ${out}`);
console.log(`Manifest: ${manifest}`);
console.log(`Files by extension: ${JSON.stringify(summary.byExt)}`);
