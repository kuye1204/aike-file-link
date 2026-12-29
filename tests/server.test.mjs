import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { startHttpServer, httpJson, httpRaw, TEST_SECRET, makeTempEnv } from './helpers.mjs';
import { signToken } from '../src/core/auth.mjs';

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

async function createEntities(base, adminToken) {
  const customer = await httpJson(base, '/api/entities', { method: 'POST', token: adminToken, json: { type: 'customer', name: 'Demo Customer' } });
  assert.equal(customer.status, 200);
  const project = await httpJson(base, '/api/entities', { method: 'POST', token: adminToken, json: { type: 'project', name: 'Demo Project', parentId: customer.data.data.id } });
  assert.equal(project.status, 200);
  const part = await httpJson(base, '/api/entities', { method: 'POST', token: adminToken, json: { type: 'part', name: 'DEMO-P001', parentId: project.data.data.id } });
  assert.equal(part.status, 200);
  return { customer: customer.data.data, project: project.data.data, part: part.data.data };
}

test('HTTP: public health/static endpoints; every API route denies anonymous access by default', async (t) => {
  const s = await startHttpServer();
  t.after(() => s.close());
  const health = await httpJson(s.base, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.data.status, 'ok');
  assert.equal(health.data.data.version, '0.1.0');

  for (const route of ['/api/me', '/api/entities', '/api/assets', '/api/audit', '/api/content?path=unlinked/readme.txt']) {
    const anonymous = await httpJson(s.base, route);
    assert.equal(anonymous.status, 401, `${route} must require authentication`);
    assert.equal(anonymous.data.ok, false);
  }
  const bad = await httpJson(s.base, '/api/entities', { token: 'not.a.valid' });
  assert.equal(bad.status, 401);
  const urlToken = await httpJson(s.base, `/api/entities?token=${encodeURIComponent(s.adminToken)}`);
  assert.equal(urlToken.status, 403);
  assert.equal(urlToken.data.error.code, 'token_in_url_forbidden');

  const page = await httpRaw(s.base, '/');
  assert.equal(page.status, 200);
  assert.match(page.buffer.toString('utf8'), /aike-file-link/);
  const traversal = await httpRaw(s.base, '/../package.json');
  assert.equal([403, 404].includes(traversal.status), true);
});

test('HTTP: admin/member flow, grants and read-only vs write permissions', async (t) => {
  const s = await startHttpServer();
  t.after(() => s.close());
  const me = await httpJson(s.base, '/api/me', { token: s.adminToken });
  assert.equal(me.status, 200);
  assert.equal(me.data.data.isAdmin, true);
  const entities = await createEntities(s.base, s.adminToken);
  const stl = s.manifest.files.find((f) => f.relativePath.endsWith('.stl'));
  const second = s.manifest.files.filter((f) => f.relativePath.endsWith('.stl'))[1];

  const memberList = await httpJson(s.base, '/api/entities', { token: s.memberToken });
  assert.equal(memberList.status, 200);
  assert.deepEqual(memberList.data.data.entities, []);
  const deniedLink = await httpJson(s.base, '/api/assets/link-indexed', { method: 'POST', token: s.memberToken, json: { entityId: entities.part.id, relativePath: stl.relativePath } });
  assert.equal(deniedLink.status, 403);

  const linked = await httpJson(s.base, '/api/assets/link-indexed', { method: 'POST', token: s.adminToken, json: { entityId: entities.part.id, relativePath: stl.relativePath } });
  assert.equal(linked.status, 200);
  const fileUid = linked.data.data.asset.fileUid;
  const original = await httpRaw(s.base, `/api/assets/${fileUid}/content`, { token: s.adminToken });
  assert.equal(original.status, 200);
  const expected = fs.readFileSync(path.join(s.indexedRoot, ...stl.relativePath.split('/')));
  assert.equal(Buffer.compare(original.buffer, expected), 0);

  const memberContent = await httpRaw(s.base, `/api/assets/${fileUid}/content`, { token: s.memberToken });
  assert.equal(memberContent.status, 403);
  const anonContent = await httpRaw(s.base, `/api/assets/${fileUid}/content`);
  assert.equal(anonContent.status, 401);

  const grant = await httpJson(s.base, '/api/admin/grants', { method: 'POST', token: s.adminToken, json: { principalId: 'member-1', scope: 'entity', scopeId: entities.project.id, permission: 'read' } });
  assert.equal(grant.status, 200);
  const memberEntities = await httpJson(s.base, '/api/entities', { token: s.memberToken });
  assert.equal(memberEntities.status, 200);
  assert.ok(memberEntities.data.data.entities.some((e) => e.id === entities.part.id));
  const memberReadContent = await httpRaw(s.base, `/api/assets/${fileUid}/content`, { token: s.memberToken });
  assert.equal(memberReadContent.status, 200);
  const memberWrite = await httpJson(s.base, '/api/assets/link-indexed', { method: 'POST', token: s.memberToken, json: { entityId: entities.part.id, relativePath: second.relativePath } });
  assert.equal(memberWrite.status, 403, 'read grant must not allow writes');
  const writeGrant = await httpJson(s.base, '/api/admin/grants', { method: 'POST', token: s.adminToken, json: { principalId: 'member-1', scope: 'entity', scopeId: entities.project.id, permission: 'write' } });
  assert.equal(writeGrant.status, 200);
  const memberWriteOk = await httpJson(s.base, '/api/assets/link-indexed', { method: 'POST', token: s.memberToken, json: { entityId: entities.part.id, relativePath: second.relativePath } });
  assert.equal(memberWriteOk.status, 200);
  const memberGrantAdmin = await httpJson(s.base, '/api/admin/grants', { method: 'POST', token: s.memberToken, json: { principalId: 'member-1', scope: 'entity', scopeId: entities.part.id, permission: 'read' } });
  assert.equal(memberGrantAdmin.status, 403);
});

test('HTTP: unlinked raw content requires explicit global permission (default deny)', async (t) => {
  const s = await startHttpServer();
  t.after(() => s.close());
  const pathName = '/api/content?path=' + encodeURIComponent('unlinked/readme.txt');
  assert.equal((await httpRaw(s.base, pathName)).status, 401);
  assert.equal((await httpRaw(s.base, pathName, { token: s.memberToken })).status, 403);
  const admin = await httpRaw(s.base, pathName, { token: s.adminToken });
  assert.equal(admin.status, 200);
  assert.match(admin.buffer.toString('utf8'), /Synthetic unlinked demo file/);
  const grant = await httpJson(s.base, '/api/admin/grants', { method: 'POST', token: s.adminToken, json: { principalId: 'member-1', scope: 'global', permission: 'content:read:unlinked' } });
  assert.equal(grant.status, 200);
  assert.equal((await httpRaw(s.base, pathName, { token: s.memberToken })).status, 200);
  const badPath = await httpRaw(s.base, '/api/content?path=' + encodeURIComponent('../outside.txt'), { token: s.adminToken });
  assert.equal(badPath.status, 400);
});

test('HTTP: raw managed import, SHA dedupe, withdraw quarantine, restore and content access', async (t) => {
  const s = await startHttpServer();
  t.after(() => s.close());
  const entities = await createEntities(s.base, s.adminToken);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="teal"/></svg>');
  const digest = sha256(svg);
  const importUrl = (fileName) => `/api/assets/import?entityId=${entities.part.id}&fileName=${encodeURIComponent(fileName)}&makePrimary=1&sha256=${digest}`;
  const first = await httpRaw(s.base, importUrl('shot.svg'), { method: 'POST', token: s.adminToken, headers: { 'content-type': 'application/octet-stream' }, body: svg });
  assert.equal(first.status, 200);
  const firstJson = JSON.parse(first.buffer.toString('utf8'));
  const uid = firstJson.data.asset.fileUid;
  assert.equal(firstJson.data.asset.sourceType, 'MANAGED_COPY');
  assert.equal(firstJson.data.asset.sha256, digest);
  assert.equal(firstJson.data.entity.coverFileUid, uid);
  const importsBefore = fs.readdirSync(path.join(s.dataDir, 'managed', 'imports')).length;
  assert.equal(importsBefore, 1);

  const dedupe = await httpJson(s.base, `/api/assets/import?entityId=${entities.part.id}&fileName=second-name.svg`, { method: 'POST', token: s.adminToken, headers: { 'content-type': 'application/octet-stream' }, body: svg });
  assert.equal(dedupe.status, 200);
  assert.equal(dedupe.data.data.reusedCopy, true);
  assert.equal(dedupe.data.data.asset.fileUid, uid);
  assert.equal(fs.readdirSync(path.join(s.dataDir, 'managed', 'imports')).length, 1);

  const content = await httpRaw(s.base, `/api/assets/${uid}/content`, { token: s.adminToken });
  assert.equal(content.status, 200);
  assert.equal(Buffer.compare(content.buffer, svg), 0);
  assert.equal(content.headers.get('content-type'), 'image/svg+xml');

  const checksumBad = await httpRaw(s.base, `/api/assets/import?entityId=${entities.part.id}&fileName=bad.svg&sha256=${'0'.repeat(64)}`, { method: 'POST', token: s.adminToken, headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('different') });
  assert.equal(checksumBad.status, 400);
  const missingEntity = await httpJson(s.base, '/api/assets/import?entityId=missing&fileName=x.svg', { method: 'POST', token: s.adminToken, headers: { 'content-type': 'application/octet-stream' }, body: svg });
  assert.equal(missingEntity.status, 404);

  const presence = await httpJson(s.base, '/api/assets/presence', { method: 'POST', token: s.adminToken, json: { fileUids: [uid] } });
  assert.equal(presence.status, 200);
  assert.equal(presence.data.data.results[uid].exists, true);

  const withdrawn = await httpJson(s.base, `/api/assets/${uid}/withdraw`, { method: 'POST', token: s.adminToken, json: { entityId: entities.part.id } });
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.data.data.action, 'retract');
  assert.equal(withdrawn.data.data.quarantine.moved, true);
  assert.equal(withdrawn.data.data.asset.status, 'RETIRED');
  const retiredContent = await httpRaw(s.base, `/api/assets/${uid}/content`, { token: s.adminToken });
  assert.equal(retiredContent.status, 410);
  const memberRestore = await httpJson(s.base, `/api/assets/${uid}/restore`, { method: 'POST', token: s.memberToken, json: {} });
  assert.equal(memberRestore.status, 403);
  const restored = await httpJson(s.base, `/api/assets/${uid}/restore`, { method: 'POST', token: s.adminToken, json: {} });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.data.restoredFile, true);
  assert.equal(restored.data.data.asset.status, 'ACTIVE');
  const contentAfter = await httpRaw(s.base, `/api/assets/${uid}/content`, { token: s.adminToken });
  assert.equal(Buffer.compare(contentAfter.buffer, svg), 0);

  const audit = await httpJson(s.base, '/api/audit?limit=200', { token: s.adminToken });
  assert.equal(audit.status, 200);
  const actions = new Set(audit.data.data.records.map((r) => r.action));
  for (const action of ['ASSET_INGEST', 'LINK_CREATE', 'COVER_SET', 'WITHDRAW', 'ASSET_QUARANTINE', 'ASSET_RESTORE']) assert.ok(actions.has(action), `missing ${action}`);
});

test('HTTP: link unlink/rebind/cover/lookup/resolve/audit endpoints and validation errors', async (t) => {
  const s = await startHttpServer();
  t.after(() => s.close());
  const entities = await createEntities(s.base, s.adminToken);
  const second = await httpJson(s.base, '/api/entities', { method: 'POST', token: s.adminToken, json: { type: 'part', name: 'DEMO-P002' } });
  const images = s.manifest.files.filter((f) => f.relativePath.endsWith('_front.svg'));
  const imageA = await httpJson(s.base, '/api/assets/link-indexed', { method: 'POST', token: s.adminToken, json: { entityId: entities.part.id, relativePath: images[0].relativePath, makePrimary: true } });
  const imageB = await httpJson(s.base, '/api/assets/link-indexed', { method: 'POST', token: s.adminToken, json: { entityId: entities.part.id, relativePath: images[1].relativePath } });
  assert.equal(imageA.data.data.entity.coverFileUid, imageA.data.data.asset.fileUid);
  const cover = await httpJson(s.base, `/api/entities/${entities.part.id}/cover`, { method: 'POST', token: s.adminToken, json: { fileUid: imageB.data.data.asset.fileUid } });
  assert.equal(cover.status, 200);
  assert.equal(cover.data.data.changed, true);
  assert.equal(cover.data.data.entity.coverFileUid, imageB.data.data.asset.fileUid);
  const badJson = await httpRaw(s.base, '/api/entities', { method: 'POST', token: s.adminToken, headers: { 'content-type': 'application/json' }, body: 'not json' });
  assert.equal(badJson.status, 400);
  assert.equal(JSON.parse(badJson.buffer.toString('utf8')).error.code, 'invalid_json');
  const rebind = await httpJson(s.base, '/api/links/rebind', { method: 'POST', token: s.adminToken, json: { fromEntityId: entities.part.id, toEntityId: second.data.data.id, fileUids: [imageB.data.data.asset.fileUid] } });
  assert.equal(rebind.status, 200);
  assert.equal(rebind.data.data.moved, 1);
  assert.equal(rebind.data.data.toEntity.coverFileUid, imageB.data.data.asset.fileUid);
  assert.equal(rebind.data.data.fromEntity.coverFileUid, imageA.data.data.asset.fileUid);
  const unlink = await httpJson(s.base, '/api/links/unlink', { method: 'POST', token: s.adminToken, json: { entityId: second.data.data.id, fileUid: imageB.data.data.asset.fileUid } });
  assert.equal(unlink.status, 200);
  assert.equal(unlink.data.data.remainingActiveLinks, 0);
  const entity = await httpJson(s.base, `/api/entities/${entities.part.id}`, { token: s.adminToken });
  assert.equal(entity.status, 200);
  assert.equal(entity.data.data.entity.assetCount, 1);
  assert.equal(entity.data.data.entity.coverFileUid, imageA.data.data.asset.fileUid);
  const assets = await httpJson(s.base, '/api/assets', { token: s.adminToken });
  assert.equal(assets.status, 200);
  assert.equal(assets.data.data.assets.length, 2);
  const assetDetail = await httpJson(s.base, `/api/assets/${imageA.data.data.asset.fileUid}`, { token: s.adminToken });
  assert.equal(assetDetail.status, 200);
  assert.equal(assetDetail.data.data.asset.fileUid, imageA.data.data.asset.fileUid);
  const resolve = await httpJson(s.base, '/api/assets/resolve', { method: 'POST', token: s.adminToken, json: { fileUid: imageA.data.data.asset.fileUid } });
  assert.equal(resolve.status, 200);
  assert.equal(resolve.data.data.registered, true);
  const auditMember = await httpJson(s.base, '/api/audit', { token: s.memberToken });
  assert.equal(auditMember.status, 403);
  const missingRoute = await httpJson(s.base, '/api/does-not-exist', { token: s.adminToken });
  assert.equal(missingRoute.status, 404);
  const badMethod = await httpJson(s.base, '/api/health', { method: 'POST', token: s.adminToken });
  assert.equal(badMethod.status, 404);
});

test('HTTP: upload size limit returns 413', async (t) => {
  const s = await startHttpServer({ maxUploadBytes: 64 });
  t.after(() => s.close());
  const entities = await createEntities(s.base, s.adminToken);
  const big = Buffer.alloc(200, 1);
  const response = await httpRaw(s.base, `/api/assets/import?entityId=${entities.part.id}&fileName=big.bin`, { method: 'POST', token: s.adminToken, headers: { 'content-type': 'application/octet-stream' }, body: big });
  assert.equal(response.status, 413);
});

test('HTTP: signed token tampering and expiry are rejected', async (t) => {
  const s = await startHttpServer();
  t.after(() => s.close());
  const token = signToken({ secret: TEST_SECRET, sub: 'admin-1', roles: ['admin'], ttlSeconds: 1, nowSeconds: Math.floor(Date.now() / 1000) - 10 });
  const expired = await httpJson(s.base, '/api/me', { token });
  assert.equal(expired.status, 401);
  assert.equal(expired.data.error.code, 'token_expired');
  const tampered = await httpJson(s.base, '/api/me', { token: s.adminToken.slice(0, -2) + 'xx' });
  assert.equal(tampered.status, 401);
});

test('CLI server starts on an ephemeral port and answers health (child process)', { timeout: 20000 }, async (t) => {
  const env = makeTempEnv({ parts: 2 });
  t.after(() => env.cleanup());
  const child = spawn(process.execPath, [path.join(process.cwd(), 'src', 'server.mjs')], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', FILE_LINK_TOKEN_SECRET: TEST_SECRET, FILE_LINK_DATA_DIR: path.join(env.root, 'data'), FILE_LINK_INDEXED_ROOT: env.indexedRoot },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill(); } catch { /* ignore */ } });
  let output = '';
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk.toString('utf8'); });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CLI did not report listening URL. stdout=${output} stderr=${errors}`)), 10000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
      const match = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`CLI exited early code=${code} stderr=${errors}`)); });
  });
  const health = await httpJson(url, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.data.name, 'aike-file-link');
  const anon = await httpJson(url, '/api/entities');
  assert.equal(anon.status, 401);
});
