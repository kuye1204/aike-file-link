#!/usr/bin/env node
// Local demo launcher. `--check` initializes demo data/tokens and exits; otherwise starts the server.
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createFileLinkServer } from '../src/server.mjs';
import { generateSyntheticWorkspace, summarizeManifest } from '../src/core/synthetic.mjs';
import { signToken } from '../src/core/auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}
const checkOnly = process.argv.includes('--check');
const base = path.resolve(arg('--runtime', path.join(ROOT, '.demo-runtime')));
fs.mkdirSync(base, { recursive: true });
const runtimeRoot = fs.mkdtempSync(path.join(base, 'run-'));
const indexedRoot = path.join(runtimeRoot, 'indexed');
const dataDir = path.join(runtimeRoot, 'data');
fs.mkdirSync(indexedRoot, { recursive: true });
const manifest = generateSyntheticWorkspace(indexedRoot, { parts: 6, manifestFile: path.join(runtimeRoot, 'manifest.json') });

const tokenSecret = crypto.randomBytes(32).toString('hex');
const app = createFileLinkServer({ dataDir, indexedRoot, tokenSecret });
const admin = { id: 'demo-admin', name: 'Demo Admin', roles: ['admin'], isAdmin: true };
const customer = app.service.createEntity(admin, { type: 'customer', name: 'Demo Customer' });
const projectA = app.service.createEntity(admin, { type: 'project', name: 'Demo Project Alpha', parentId: customer.id });
const projectB = app.service.createEntity(admin, { type: 'project', name: 'Demo Project Beta', parentId: customer.id });
const partA = app.service.createEntity(admin, { type: 'part', name: 'DEMO-P001', parentId: projectA.id });
const partB = app.service.createEntity(admin, { type: 'part', name: 'DEMO-P002', parentId: projectB.id });
const partC = app.service.createEntity(admin, { type: 'part', name: 'DEMO-P003', parentId: projectA.id });

const linked = [];
for (const file of manifest.files) {
  if (file.relativePath.startsWith('project-alpha/DEMO-P001_') && linked.length < 4) {
    const result = app.service.linkIndexed(admin, { entityId: partA.id, relativePath: file.relativePath, makePrimary: file.mediaKind === 'IMAGE' });
    linked.push({ entity: partA.name, path: file.relativePath, fileUid: result.asset.fileUid, isPrimary: result.entity.assets.some((a) => a.isPrimary && a.fileUid === result.asset.fileUid) });
  } else if (file.relativePath.startsWith('project-alpha/DEMO-P003_') && linked.length < 6) {
    const result = app.service.linkIndexed(admin, { entityId: partC.id, relativePath: file.relativePath });
    linked.push({ entity: partC.name, path: file.relativePath, fileUid: result.asset.fileUid });
  } else if (file.relativePath.startsWith('project-beta/DEMO-P002_') && linked.length < 7) {
    const result = app.service.linkIndexed(admin, { entityId: partB.id, relativePath: file.relativePath });
    linked.push({ entity: partB.name, path: file.relativePath, fileUid: result.asset.fileUid });
  }
}
// A member principal with read/write access only to Demo Project Alpha; Demo Project Beta stays denied.
const grant = app.service.createGrant(admin, { principalId: 'demo-member', scope: 'entity', scopeId: projectA.id, permission: 'write' });
// Keep the demo simple: also grant read on Beta? No — leave Beta denied to demonstrate default deny.
const adminToken = signToken({ secret: tokenSecret, sub: 'demo-admin', name: 'Demo Admin', roles: ['admin'], ttlSeconds: 7200 });
const memberToken = signToken({ secret: tokenSecret, sub: 'demo-member', name: 'Demo Member', roles: ['member'], ttlSeconds: 7200 });
const summary = summarizeManifest(manifest);
console.log(`Demo data initialized: ${summary.files} synthetic files in ${indexedRoot}`);
console.log(`Entities: customer=${customer.id} projectA=${projectA.id} projectB=${projectB.id} partA=${partA.id} partB=${partB.id} partC=${partC.id}`);
console.log(`Linked files: ${linked.length}; grant for demo-member on projectA=${grant.grant.id}`);
if (checkOnly) {
  console.log('DEMO_CHECK_OK');
  process.exit(0);
}
const parsedPort = Number.parseInt(arg('--port', process.env.PORT || '8787'), 10);
const port = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 8787;
const host = arg('--host', '127.0.0.1');
const info = await app.listen(port, host);
console.log(`Demo server: ${info.url}`);
console.log(`ADMIN_TOKEN=${adminToken}`);
console.log(`MEMBER_TOKEN=${memberToken}`);
console.log('Paste a token into the demo UI. Member can only read Demo Project Alpha; Demo Project Beta and unlinked files are denied by default.');
const shutdown = async () => { await info.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
