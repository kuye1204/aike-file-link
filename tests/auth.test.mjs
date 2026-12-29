import test from 'node:test';
import assert from 'node:assert/strict';
import { signToken, verifyToken, bearerFromAuthorizationHeader } from '../src/core/auth.mjs';
import { FileLinkError } from '../src/core/errors.mjs';
import {
  canAccessEntity, canReadAsset, canReadUnlinkedIndexed, canWriteEntity, hasGlobalGrant,
} from '../src/core/policy.mjs';

const SECRET = 'unit-test-secret-0123456789-abcdefghijklmnopqrstuvwxyz';

test('signToken / verifyToken roundtrip preserves claims and admin role', () => {
  const token = signToken({ secret: SECRET, sub: 'u-1', name: 'User One', roles: ['admin', 'editor'], ttlSeconds: 60, nowSeconds: 1000 });
  assert.equal(typeof token, 'string');
  assert.ok(!token.includes(SECRET));
  const actor = verifyToken(token, SECRET, { nowSeconds: 1010 });
  assert.deepEqual(actor, { id: 'u-1', name: 'User One', roles: ['admin', 'editor'], isAdmin: true, issuedAt: 1000, expiresAt: 1060 });
});

test('verifyToken rejects tampered, malformed, wrong-secret and expired tokens with 401', () => {
  const token = signToken({ secret: SECRET, sub: 'u-1', roles: ['member'], nowSeconds: 1000, ttlSeconds: 10 });
  const parts = token.split('.');
  const tampered = [parts[0], parts[1], 'AAAA' + parts[2].slice(4)].join('.');
  assert.throws(() => verifyToken(tampered, SECRET, { nowSeconds: 1001 }), (error) => error instanceof FileLinkError && error.status === 401 && error.code === 'token_invalid');
  assert.throws(() => verifyToken('not-a-token', SECRET), (error) => error.status === 401);
  assert.throws(() => verifyToken(token, 'another-secret-0123456789abcdef', { nowSeconds: 1001 }), (error) => error.code === 'token_invalid');
  assert.throws(() => verifyToken(token, SECRET, { nowSeconds: 9999 }), (error) => error.status === 401 && error.code === 'token_expired');
});

test('token secrets shorter than 16 characters are rejected', () => {
  assert.throws(() => signToken({ secret: 'short', sub: 'u-1' }), /at least 16/);
  assert.throws(() => verifyToken('a.b.c', 'short'), /at least 16/);
});

test('bearerFromAuthorizationHeader accepts only a Bearer token', () => {
  assert.equal(bearerFromAuthorizationHeader('Bearer abc.def.ghi'), 'abc.def.ghi');
  assert.equal(bearerFromAuthorizationHeader('bearer   token'), 'token');
  assert.equal(bearerFromAuthorizationHeader('Basic abc'), '');
  assert.equal(bearerFromAuthorizationHeader(''), '');
});

test('policy defaults to deny for anonymous, ungranted members and unlinked assets', () => {
  const admin = { id: 'a', name: 'A', roles: ['admin'], isAdmin: true };
  const member = { id: 'm', name: 'M', roles: ['member'], isAdmin: false };
  const db = {
    entities: [{ id: 'e1', parentId: null }, { id: 'e2', parentId: 'e1' }, { id: 'e3', parentId: null }],
    assets: [{ id: 'as1' }, { id: 'as2' }, { id: 'as3' }],
    links: [
      { entityId: 'e2', assetId: 'as1', active: true },
      { entityId: 'e3', assetId: 'as2', active: true },
      { entityId: 'e3', assetId: 'as3', active: false },
    ],
    grants: [],
  };
  assert.equal(canAccessEntity(db, null, 'e1', 'read'), false);
  assert.equal(canAccessEntity(db, member, 'e1', 'read'), false);
  assert.equal(canWriteEntity(db, member, 'e1'), false);
  assert.equal(canReadAsset(db, member, db.assets[0]), false);
  assert.equal(canReadAsset(db, member, db.assets[2]), false);
  assert.equal(canReadUnlinkedIndexed(db, member), false);
  assert.equal(canReadUnlinkedIndexed(db, null), false);
  assert.equal(canAccessEntity(db, admin, 'e1', 'read'), true);
  assert.equal(canAccessEntity(db, admin, 'missing', 'read'), false);
  assert.equal(canReadAsset(db, admin, db.assets[0]), true);
});

test('entity grants are inherited by descendants; write implies read; global unlinked permission is explicit', () => {
  const admin = { id: 'a', name: 'A', roles: ['admin'], isAdmin: true };
  const member = { id: 'm', name: 'M', roles: ['member'], isAdmin: false };
  const db = {
    entities: [{ id: 'e1', parentId: null }, { id: 'e2', parentId: 'e1' }, { id: 'e3', parentId: null }],
    assets: [{ id: 'as1' }, { id: 'as2' }, { id: 'as3' }],
    links: [
      { entityId: 'e2', assetId: 'as1', active: true },
      { entityId: 'e3', assetId: 'as2', active: true },
      { entityId: 'e3', assetId: 'as3', active: false },
    ],
    grants: [],
  };
  return (async () => {
    // Simulate grants being added/removed on the in-memory document.
    db.grants.push({ principalId: 'm', scope: 'entity', scopeId: 'e1', permission: 'write' });
    assert.equal(canAccessEntity(db, member, 'e2', 'read'), true);
    assert.equal(canWriteEntity(db, member, 'e2'), true);
    assert.equal(canAccessEntity(db, member, 'e3', 'read'), false);
    assert.equal(canReadAsset(db, member, db.assets[0]), true);
    assert.equal(canReadAsset(db, member, db.assets[1]), false);
    assert.equal(canReadAsset(db, member, db.assets[2]), false);
    db.grants.push({ principalId: 'm', scope: 'global', scopeId: null, permission: 'content:read:unlinked' });
    assert.equal(hasGlobalGrant(db, 'm', 'content:read:unlinked'), true);
    assert.equal(canReadUnlinkedIndexed(db, member), true);
    assert.equal(canReadAsset(db, member, db.assets[2]), true);
    assert.equal(canAccessEntity(db, admin, 'e1', 'read'), true);
  })();
});
