// Default-deny authorization for the generic file-link model.
// Anonymous actors are never allowed. A principal only has the permissions explicitly
// granted on an entity (or its ancestors) or globally; the `admin` token role bypasses grants.

export function findEntity(db, entityId) {
  return db.entities.find((entity) => entity.id === entityId) || null;
}

export function entityAncestorIds(db, entityId) {
  const chain = [];
  let current = findEntity(db, entityId);
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.push(current.id);
    current = current.parentId ? findEntity(db, current.parentId) : null;
  }
  return chain;
}

export function hasGlobalGrant(db, actorId, permission) {
  return db.grants.some((grant) => grant.principalId === actorId && grant.scope === 'global' && grant.permission === permission);
}

export function canAccessEntity(db, actor, entityId, mode = 'read') {
  if (!actor || !actor.id) return false;
  if (!findEntity(db, entityId)) return false;
  if (actor.isAdmin) return true;
  const chain = entityAncestorIds(db, entityId);
  for (const grant of db.grants) {
    if (grant.principalId !== actor.id || grant.scope !== 'entity' || !chain.includes(grant.scopeId)) continue;
    if (mode === 'read' && (grant.permission === 'read' || grant.permission === 'write')) return true;
    if (mode === 'write' && grant.permission === 'write') return true;
  }
  return false;
}

export function canReadUnlinkedIndexed(db, actor) {
  if (!actor || !actor.id) return false;
  return Boolean(actor.isAdmin) || hasGlobalGrant(db, actor.id, 'content:read:unlinked');
}

export function activeLinksForAsset(db, assetId) {
  return db.links.filter((link) => link.assetId === assetId && link.active);
}

/**
 * Asset read policy:
 * - admin: allowed for existing assets
 * - linked asset: allowed only if at least one active link points to an entity readable by the actor
 * - unlinked asset (or no active links): denied unless the actor has the global `content:read:unlinked` grant.
 */
export function canReadAsset(db, actor, asset) {
  if (!actor || !actor.id || !asset) return false;
  if (actor.isAdmin) return true;
  const links = activeLinksForAsset(db, asset.id);
  if (!links.length) return hasGlobalGrant(db, actor.id, 'content:read:unlinked');
  return links.some((link) => canAccessEntity(db, actor, link.entityId, 'read'));
}

export function canWriteEntity(db, actor, entityId) {
  return canAccessEntity(db, actor, entityId, 'write');
}
