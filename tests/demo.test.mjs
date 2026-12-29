import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

test('demo launcher initializes synthetic data, serves UI/API and enforces member default deny', { timeout: 20000 }, async (t) => {
  const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'aike-file-link-demo-'));
  const child = spawn(process.execPath, [path.join(process.cwd(), 'scripts', 'demo.mjs'), '--port', '0', '--runtime', runtime], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill(); } catch { /* ignore */ } fs.rmSync(runtime, { recursive: true, force: true }); });
  let output = '';
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk.toString('utf8'); });
  const info = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`demo did not start: stdout=${output} stderr=${errors}`)), 10000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      const url = /Demo server: (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      const admin = /ADMIN_TOKEN=([^\s]+)/.exec(output);
      const member = /MEMBER_TOKEN=([^\s]+)/.exec(output);
      if (url && admin && member) { clearTimeout(timer); resolve({ url: url[1], admin: admin[1], member: member[1] }); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`demo exited code=${code} stderr=${errors}`)); });
  });
  const health = await fetch(`${info.url}/api/health`).then((r) => r.json());
  assert.equal(health.data.name, 'aike-file-link');
  const page = await fetch(`${info.url}/`).then((r) => r.text());
  assert.match(page, /aike-file-link/);
  const adminEntities = await fetch(`${info.url}/api/entities`, { headers: { Authorization: `Bearer ${info.admin}` } }).then((r) => r.json());
  assert.equal(adminEntities.data.entities.length, 6);
  const memberEntities = await fetch(`${info.url}/api/entities`, { headers: { Authorization: `Bearer ${info.member}` } }).then((r) => r.json());
  const names = memberEntities.data.entities.map((e) => e.name);
  assert.ok(names.includes('Demo Project Alpha'));
  assert.ok(!names.includes('Demo Project Beta'), 'member must not see the ungranted project');
  const rawDenied = await fetch(`${info.url}/api/content?path=${encodeURIComponent('unlinked/readme.txt')}`, { headers: { Authorization: `Bearer ${info.member}` } });
  assert.equal(rawDenied.status, 403);
  const anonymous = await fetch(`${info.url}/api/entities`);
  assert.equal(anonymous.status, 401);
});

test('demo check preserves files in the selected parent', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'afl-parent-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const marker = path.join(base, 'keep.txt');
  fs.writeFileSync(marker, 'keep');
  const result = spawnSync(process.execPath, ['scripts/demo.mjs','--check','--runtime',base], { timeout: 10000 });
  assert.equal(result.status, 0);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
});
