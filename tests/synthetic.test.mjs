import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateSyntheticWorkspace, summarizeManifest } from '../src/core/synthetic.mjs';

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afl-synthetic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('synthetic generator is deterministic, self-consistent and uses only synthetic content', (t) => {
  const rootA = path.join(tempDir(t), 'workspace-a');
  const rootB = path.join(tempDir(t), 'workspace-b');
  const manifestFile = path.join(tempDir(t), 'manifest.json');
  const a = generateSyntheticWorkspace(rootA, { parts: 4, manifestFile });
  const b = generateSyntheticWorkspace(rootB, { parts: 4 });
  assert.equal(a.schema, 'aike-file-link-demo/v1');
  assert.equal(a.files.length, b.files.length);
  assert.deepEqual(a.files.map((f) => f.sha256), b.files.map((f) => f.sha256), 'same seed generates identical bytes');
  assert.ok(a.files.some((f) => f.relativePath.endsWith('.stl')));
  assert.ok(a.files.some((f) => f.relativePath.endsWith('.step')));
  assert.ok(a.files.some((f) => f.relativePath.endsWith('_front.svg')));
  assert.ok(a.files.some((f) => f.relativePath.endsWith('.prt')));
  assert.ok(a.files.some((f) => f.relativePath.endsWith('.pdf')));
  assert.ok(a.files.some((f) => f.relativePath.startsWith('unlinked/')));
  for (const file of a.files) {
    const full = path.join(rootA, ...file.relativePath.split('/'));
    assert.equal(fs.statSync(full).size, file.sizeBytes);
    assert.equal(sha256(fs.readFileSync(full)), file.sha256);
  }
  const onDiskManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.equal(onDiskManifest.files.length, a.files.length);
  assert.equal(summarizeManifest(a).files, a.files.length);
});

test('synthetic generator supports custom prefix/parts and protects existing output', (t) => {
  const root = path.join(tempDir(t), 'custom-workspace');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'stale.txt'), 'stale');
  assert.throws(() => generateSyntheticWorkspace(root), /empty/);
  assert.equal(fs.readFileSync(path.join(root, 'stale.txt'), 'utf8'), 'stale');
  const manifest = generateSyntheticWorkspace(tempDir(t), { parts: 6, prefix: 'SAMPLE', projects: ['alpha', 'beta', 'gamma'] });
  const stl = manifest.files.filter((f) => f.relativePath.endsWith('.stl') && f.relativePath.startsWith('alpha/'));
  assert.ok(stl.length >= 1);
  assert.ok(stl.every((f) => f.relativePath.includes('SAMPLE-P')));
  assert.ok(manifest.files.some((f) => f.relativePath.startsWith('gamma/')));
});

test('synthetic STEP file is explicitly marked as a placeholder (no real CAD claim)', (t) => {
  const root = path.join(tempDir(t), 'workspace');
  const manifest = generateSyntheticWorkspace(root, { parts: 2 });
  const step = manifest.files.find((f) => f.relativePath.endsWith('.step'));
  const text = fs.readFileSync(path.join(root, ...step.relativePath.split('/')), 'utf8');
  assert.match(text, /ISO-10303-21/);
  assert.match(text, /Synthetic demo placeholder/i);
});

test('preserves existing manifest and restricts generated names', t => {
  const root = tempDir(t);
  const manifestFile = path.join(tempDir(t), 'manifest.json');
  fs.writeFileSync(manifestFile, 'keep');
  assert.throws(() => generateSyntheticWorkspace(root, { manifestFile }), /already exists/);
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), 'keep');
  assert.throws(() => generateSyntheticWorkspace(root, { projects: ['../outside'] }), /project names/);
  assert.deepEqual(fs.readdirSync(root), []);
});
