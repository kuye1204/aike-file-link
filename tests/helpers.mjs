import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateSyntheticWorkspace } from '../src/core/synthetic.mjs';
import { createLayout } from '../src/core/storage.mjs';
import { FileLinkStore } from '../src/core/store.mjs';
import { FileLinkService } from '../src/core/service.mjs';
import { createFileLinkServer } from '../src/server.mjs';
import { signToken } from '../src/core/auth.mjs';

export const TEST_SECRET = 'test-secret-0123456789-abcdefghijklmnopqrstuvwxyz';

export function makeTempEnv({ parts = 4 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aike-file-link-test-'));
  const indexedRoot = path.join(root, 'indexed');
  const dataDir = path.join(root, 'data');
  const manifest = generateSyntheticWorkspace(indexedRoot, { parts, seed: 'test-seed' });
  return {
    root,
    indexedRoot,
    dataDir,
    manifest,
    cleanup() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}

export function makeServiceEnv(options = {}) {
  const env = makeTempEnv(options);
  const layout = createLayout({ dataDir: env.dataDir, indexedRoot: env.indexedRoot });
  const store = new FileLinkStore({ dbFile: layout.dbFile });
  const service = new FileLinkService({ store, layout });
  const admin = { id: 'admin-1', name: 'Admin', roles: ['admin'], isAdmin: true };
  const member = { id: 'member-1', name: 'Member', roles: ['member'], isAdmin: false };
  const other = { id: 'member-2', name: 'Other', roles: ['member'], isAdmin: false };
  return { ...env, layout, store, service, admin, member, other };
}

export function jsonHeaders(token, extra = {}) {
  const headers = { ...extra };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

export async function startHttpServer({ maxUploadBytes } = {}) {
  const env = makeTempEnv({ parts: 4 });
  const app = createFileLinkServer({
    dataDir: env.dataDir,
    indexedRoot: env.indexedRoot,
    tokenSecret: TEST_SECRET,
    maxUploadBytes,
  });
  const info = await app.listen(0, '127.0.0.1');
  const adminToken = signToken({ secret: TEST_SECRET, sub: 'admin-1', name: 'Admin', roles: ['admin'] });
  const memberToken = signToken({ secret: TEST_SECRET, sub: 'member-1', name: 'Member', roles: ['member'] });
  return {
    ...env, app, info, base: info.url, adminToken, memberToken,
    async close() { await info.close(); env.cleanup(); },
  };
}

export async function httpJson(base, pathName, { method = 'GET', token, json, body, headers = {} } = {}) {
  const h = jsonHeaders(token, headers);
  let payload = body;
  if (json !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(json); }
  const response = await fetch(`${base}${pathName}`, { method, headers: h, body: payload, signal: AbortSignal.timeout(5000) });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}

export async function httpRaw(base, pathName, { method = 'GET', token, headers = {}, body } = {}) {
  const response = await fetch(`${base}${pathName}`, { method, headers: jsonHeaders(token, headers), body, signal: AbortSignal.timeout(5000) });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { status: response.status, buffer, headers: response.headers };
}

export function listFilesRecursive(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}
