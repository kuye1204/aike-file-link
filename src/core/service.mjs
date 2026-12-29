import fs from 'node:fs';
import path from 'node:path';
import { FileLinkError } from './errors.mjs';
import {
  canAccessEntity, canReadAsset, canReadUnlinkedIndexed, canWriteEntity, findEntity, hasGlobalGrant,
} from './policy.mjs';
import {
  moveFileSafe, removeFileQuietly, resolveExistingIndexedFile, resolveIndexedPath,
  resolveManagedFilePath, resolveQuarantineFilePath,
} from './storage.mjs';
import {
  cleanText, extOf, mediaKindForFileName, normalizeRelPath, normalizeSha256, randomId, safeSegment, sha256Hex,
} from './util.mjs';

const GRANT_PERMISSIONS = new Set(['read', 'write', 'content:read:unlinked']);

function requireActor(actor) {
  if (!actor || !actor.id) throw new FileLinkError(401, 'auth_required', 'Authentication is required');
  return actor;
}

function requireAdmin(actor, code = 'forbidden') {
  requireActor(actor);
  if (!actor.isAdmin) throw new FileLinkError(403, code, 'Administrator role is required');
}

export function publicAsset(asset) {
  if (!asset) return null;
  return {
    id: asset.id,
    fileUid: asset.fileUid,
    sourceType: asset.sourceType,
    relativePath: asset.relativePath ?? null,
    storedPath: asset.storedPath ?? null,
    fileName: asset.fileName,
    ext: asset.ext,
    mediaKind: asset.mediaKind,
    sizeBytes: asset.sizeBytes,
    mtime: asset.mtime,
    sha256: asset.sha256 ?? null,
    status: asset.status,
    quarantinePath: asset.quarantinePath ?? null,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    retiredAt: asset.retiredAt ?? null,
  };
}

export class FileLinkService {
  constructor({ store, layout, now }) {
    this.store = store;
    this.layout = layout;
    this.now = now || store.now || (() => new Date().toISOString());
  }

  nowIso() { return this.now(); }

  audit(db, actor, action, { entityId = null, asset = null, detail = null } = {}) {
    db.audits.push({
      id: randomId(),
      at: this.nowIso(),
      action,
      actorId: actor?.id || null,
      actorName: actor?.name || '',
      entityId,
      assetId: asset?.id || null,
      fileUid: asset?.fileUid || null,
      detail: detail ?? null,
    });
  }

  assetByUid(db, fileUid) {
    return db.assets.find((asset) => asset.fileUid === fileUid) || null;
  }

  entitySummary(db, entity) {
    const links = db.links
      .filter((link) => link.entityId === entity.id && link.active)
      .sort((a, b) => String(b.linkedAt).localeCompare(String(a.linkedAt)));
    const assets = links.map((link) => {
      const asset = db.assets.find((a) => a.id === link.assetId);
      return {
        linkId: link.id,
        role: link.role,
        linkedAt: link.linkedAt,
        isPrimary: entity.coverAssetId === link.assetId,
        ...publicAsset(asset),
      };
    });
    const cover = entity.coverAssetId ? db.assets.find((a) => a.id === entity.coverAssetId) : null;
    return {
      id: entity.id,
      type: entity.type,
      name: entity.name,
      parentId: entity.parentId ?? null,
      coverAssetId: entity.coverAssetId ?? null,
      coverFileUid: cover ? cover.fileUid : null,
      assetCount: assets.length,
      assets,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
    };
  }

  entityBrief(db, entity) {
    const cover = entity.coverAssetId ? db.assets.find((a) => a.id === entity.coverAssetId) : null;
    return {
      id: entity.id,
      type: entity.type,
      name: entity.name,
      parentId: entity.parentId ?? null,
      coverFileUid: cover ? cover.fileUid : null,
      assetCount: db.links.filter((l) => l.entityId === entity.id && l.active).length,
    };
  }

  linkAssetToEntity(db, actor, entity, asset, { makePrimary = false } = {}) {
    let link = db.links.find((row) => row.entityId === entity.id && row.assetId === asset.id);
    const now = this.nowIso();
    const role = asset.mediaKind === 'IMAGE' ? 'IMAGE' : 'FILE';
    let reusedLink = false;
    if (link && link.active) {
      reusedLink = true;
    } else if (link) {
      link.active = true;
      link.role = role;
      link.linkedAt = now;
      link.linkedBy = actor.id;
      link.unlinkedAt = null;
      link.unlinkedBy = null;
      this.audit(db, actor, 'LINK_RELINK', { entityId: entity.id, asset, detail: { role, sourceType: asset.sourceType } });
    } else {
      link = { id: randomId(), entityId: entity.id, assetId: asset.id, role, active: true, linkedAt: now, linkedBy: actor.id, unlinkedAt: null, unlinkedBy: null };
      db.links.push(link);
      this.audit(db, actor, 'LINK_CREATE', { entityId: entity.id, asset, detail: { role, sourceType: asset.sourceType } });
    }
    let coverChanged = false;
    if (asset.mediaKind === 'IMAGE' && (makePrimary || !entity.coverAssetId)) {
      if (entity.coverAssetId !== asset.id) {
        const previousAssetId = entity.coverAssetId || null;
        entity.coverAssetId = asset.id;
        entity.updatedAt = now;
        coverChanged = true;
        this.audit(db, actor, previousAssetId ? 'COVER_REPLACE' : 'COVER_SET', {
          entityId: entity.id, asset, detail: { previousAssetId },
        });
      }
    }
    return { linkId: link.id, reusedLink, role, coverChanged };
  }

  refreshCoverAfterRemoval(db, entity, removedAssetId) {
    if (entity.coverAssetId !== removedAssetId) return;
    const next = db.links
      .filter((link) => link.entityId === entity.id && link.active && link.assetId !== removedAssetId)
      .map((link) => ({ link, asset: db.assets.find((a) => a.id === link.assetId) }))
      .filter((row) => row.asset && row.asset.mediaKind === 'IMAGE' && row.asset.status === 'ACTIVE')
      .sort((a, b) => String(b.link.linkedAt).localeCompare(String(a.link.linkedAt)))[0];
    entity.coverAssetId = next ? next.asset.id : null;
    entity.updatedAt = this.nowIso();
  }

  // ------------------------------ entities
  createEntity(actor, { type, name, parentId = null } = {}) {
    requireActor(actor);
    if (!actor.isAdmin) throw new FileLinkError(403, 'forbidden', 'Administrator role is required to manage entities');
    const entityType = cleanText(type, 60);
    const entityName = cleanText(name, 160);
    if (!entityType) throw new FileLinkError(400, 'entity_type_required', 'entity type is required');
    if (!entityName) throw new FileLinkError(400, 'entity_name_required', 'entity name is required');
    return this.store.mutate((db) => {
      if (parentId) {
        if (!findEntity(db, parentId)) throw new FileLinkError(404, 'parent_not_found', 'Parent entity not found');
      }
      const now = this.nowIso();
      const entity = { id: randomId(), type: entityType, name: entityName, parentId: parentId || null, coverAssetId: null, createdAt: now, updatedAt: now };
      db.entities.push(entity);
      this.audit(db, actor, 'ENTITY_CREATE', { entityId: entity.id, detail: { type: entityType, name: entityName, parentId: entity.parentId } });
      return this.entitySummary(db, entity);
    });
  }

  listEntities(actor) {
    requireActor(actor);
    const db = this.store.snapshot();
    const list = db.entities.filter((entity) => canAccessEntity(db, actor, entity.id, 'read'));
    return { entities: list.map((entity) => this.entityBrief(db, entity)) };
  }

  getEntity(actor, entityId) {
    requireActor(actor);
    const db = this.store.snapshot();
    const entity = findEntity(db, entityId);
    if (!entity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
    if (!canAccessEntity(db, actor, entityId, 'read')) throw new FileLinkError(403, 'forbidden', 'No read access to this entity');
    return { entity: this.entitySummary(db, entity) };
  }

  // ------------------------------ grants
  createGrant(actor, { principalId, scope = 'entity', scopeId = null, permission } = {}) {
    requireAdmin(actor);
    const principal = cleanText(principalId, 120);
    if (!principal) throw new FileLinkError(400, 'principal_required', 'principalId is required');
    if (!GRANT_PERMISSIONS.has(permission)) throw new FileLinkError(400, 'invalid_permission', 'permission must be read, write or content:read:unlinked');
    if (!['entity', 'global'].includes(scope)) throw new FileLinkError(400, 'invalid_scope', 'scope must be entity or global');
    if (scope === 'global' && permission !== 'content:read:unlinked') throw new FileLinkError(400, 'invalid_grant', 'Global scope only supports content:read:unlinked');
    return this.store.mutate((db) => {
      if (scope === 'entity' && !findEntity(db, scopeId)) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
      const targetScopeId = scope === 'entity' ? scopeId : null;
      const existing = db.grants.find((g) => g.principalId === principal && g.scope === scope && g.scopeId === targetScopeId && g.permission === permission);
      if (existing) return { grant: { ...existing }, reused: true };
      const grant = { id: randomId(), principalId: principal, scope, scopeId: targetScopeId, permission, createdAt: this.nowIso(), createdBy: actor.id };
      db.grants.push(grant);
      this.audit(db, actor, 'GRANT_ADD', { entityId: targetScopeId, detail: { principalId: principal, scope, scopeId: targetScopeId, permission } });
      return { grant: { ...grant }, reused: false };
    });
  }

  listGrants(actor) {
    requireAdmin(actor);
    return { grants: this.store.snapshot().grants.map((grant) => ({ ...grant })) };
  }

  revokeGrant(actor, grantId) {
    requireAdmin(actor);
    return this.store.mutate((db) => {
      const index = db.grants.findIndex((grant) => grant.id === grantId);
      if (index < 0) throw new FileLinkError(404, 'grant_not_found', 'Grant not found');
      const [grant] = db.grants.splice(index, 1);
      this.audit(db, actor, 'GRANT_REVOKE', { entityId: grant.scopeId || null, detail: { principalId: grant.principalId, permission: grant.permission } });
      return { revoked: true, grant: { ...grant } };
    });
  }

  // ------------------------------ assets: indexed + managed
  linkIndexed(actor, { entityId, relativePath, makePrimary = false } = {}) {
    requireActor(actor);
    // Deny before touching indexed files so unauthorized callers cannot probe path existence.
    const preDb = this.store.snapshot();
    const preEntity = findEntity(preDb, entityId);
    if (!preEntity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
    if (!canWriteEntity(preDb, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the target entity is required');
    let resolved;
    try {
      resolved = resolveExistingIndexedFile(this.layout.indexedRoot, relativePath);
    } catch (error) {
      if (error instanceof FileLinkError && error.code === 'file_missing') {
        throw new FileLinkError(404, 'indexed_file_missing', 'Indexed file does not exist');
      }
      throw error;
    }
    const rel = normalizeRelPath(relativePath);
    return this.store.mutate((db) => {
      const entity = findEntity(db, entityId);
      if (!entity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
      if (!canWriteEntity(db, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the target entity is required');
      const now = this.nowIso();
      const fileName = path.posix.basename(rel);
      const ext = extOf(fileName);
      const mediaKind = mediaKindForFileName(fileName);
      if (makePrimary === true && mediaKind !== 'IMAGE') throw new FileLinkError(400, 'image_required', 'Only image assets can be set as cover');
      let asset = db.assets.find((row) => row.sourceType === 'INDEXED' && row.relativePath === rel);
      let reusedAsset = false;
      if (asset) {
        reusedAsset = true;
        asset.fileName = fileName;
        asset.ext = ext;
        asset.mediaKind = mediaKind;
        asset.sizeBytes = resolved.stat.size;
        asset.mtime = resolved.stat.mtime.toISOString();
        asset.updatedAt = now;
        const duplicate = db.assets.find((row) => row.id !== asset.id && row.fileUid === asset.fileUid);
        if (duplicate) throw new FileLinkError(409, 'duplicate_file_uid', 'Duplicate asset identity');
      } else {
        asset = {
          id: randomId(), fileUid: randomId(), sourceType: 'INDEXED', relativePath: rel, storedPath: null,
          fileName, ext, mediaKind, sizeBytes: resolved.stat.size, mtime: resolved.stat.mtime.toISOString(),
          sha256: null, status: 'ACTIVE', createdAt: now, updatedAt: now, retiredAt: null, retiredBy: null,
          retireReason: null, quarantinePath: null, createdBy: actor.id,
        };
        db.assets.push(asset);
        this.audit(db, actor, 'ASSET_REGISTER', { entityId, asset, detail: { sourceType: 'INDEXED', relativePath: rel, sizeBytes: asset.sizeBytes } });
      }
      const linkResult = this.linkAssetToEntity(db, actor, entity, asset, { makePrimary: makePrimary === true });
      return {
        asset: publicAsset(asset),
        entity: this.entitySummary(db, entity),
        linkId: linkResult.linkId,
        reusedAsset,
        reusedLink: linkResult.reusedLink,
        coverChanged: linkResult.coverChanged,
      };
    });
  }

  importManaged(actor, { entityId, fileName, bytes, expectedSha256 = null, makePrimary = false } = {}) {
    requireActor(actor);
    if (!Buffer.isBuffer(bytes)) throw new FileLinkError(400, 'bytes_required', 'File bytes are required');
    const safeName = safeSegment(fileName, 160);
    if (!safeName) throw new FileLinkError(400, 'invalid_file_name', 'A valid file name is required');
    if (makePrimary === true && mediaKindForFileName(safeName) !== 'IMAGE') throw new FileLinkError(400, 'image_required', 'Only image assets can be set as cover');
    const digest = sha256Hex(bytes);
    const expected = expectedSha256 ? normalizeSha256(expectedSha256) : null;
    if (expectedSha256 && !expected) throw new FileLinkError(400, 'invalid_checksum', 'sha256 must be 64 hexadecimal characters');
    if (expected && expected !== digest) throw new FileLinkError(400, 'checksum_mismatch', 'Content checksum does not match the expected value');

    // Validate access up front (before any filesystem write).
    const pre = this.store.snapshot();
    const preEntity = findEntity(pre, entityId);
    if (!preEntity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
    if (!canWriteEntity(pre, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the target entity is required');

    let createdFile = null;
    try {
      return this.store.mutate((db) => {
        const entity = findEntity(db, entityId);
        if (!entity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
        if (!canWriteEntity(db, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the target entity is required');
        const now = this.nowIso();
        let asset = null;
        let reusedCopy = false;
        // Reuse an active managed copy with the same content only when the actor can read it.
        const candidates = db.assets.filter((row) => row.sourceType === 'MANAGED_COPY' && row.status === 'ACTIVE' && row.sha256 === digest);
        for (const candidate of candidates) {
          if (canReadAsset(db, actor, candidate)) { asset = candidate; reusedCopy = true; break; }
        }
        let ingestAudit = false;
        if (!asset) {
          const importId = `imp-${Date.now().toString(36)}-${randomId().slice(0, 8)}`;
          const storedPath = `${importId}/${safeName}`;
          const fullPath = path.join(this.layout.importsDir, importId, safeName);
          fs.mkdirSync(path.dirname(fullPath), { recursive: true });
          fs.writeFileSync(fullPath, bytes);
          createdFile = fullPath;
          const ext = extOf(safeName);
          asset = {
            id: randomId(), fileUid: randomId(), sourceType: 'MANAGED_COPY', relativePath: null, storedPath,
            fileName: safeName, ext, mediaKind: mediaKindForFileName(safeName), sizeBytes: bytes.length,
            mtime: now, sha256: digest, status: 'ACTIVE', createdAt: now, updatedAt: now, retiredAt: null,
            retiredBy: null, retireReason: null, quarantinePath: null, createdBy: actor.id,
          };
          db.assets.push(asset);
          ingestAudit = true;
        }
        if (ingestAudit) {
          this.audit(db, actor, 'ASSET_INGEST', { entityId, asset, detail: { storedPath: asset.storedPath, sha256: digest, sizeBytes: bytes.length, reusedCopy: false } });
        }
        const linkResult = this.linkAssetToEntity(db, actor, entity, asset, { makePrimary: makePrimary === true });
        return {
          asset: publicAsset(asset),
          entity: this.entitySummary(db, entity),
          linkId: linkResult.linkId,
          reusedCopy,
          reusedLink: linkResult.reusedLink,
          coverChanged: linkResult.coverChanged,
        };
      });
    } catch (error) {
      if (createdFile) removeFileQuietly(createdFile);
      throw error;
    }
  }

  lookupBySha(actor, sha256Input) {
    requireActor(actor);
    const digest = normalizeSha256(sha256Input);
    if (!digest) throw new FileLinkError(400, 'invalid_checksum', 'sha256 must be 64 hexadecimal characters');
    const db = this.store.snapshot();
    const asset = db.assets
      .filter((row) => row.sourceType === 'MANAGED_COPY' && row.status === 'ACTIVE' && row.sha256 === digest)
      .find((row) => canReadAsset(db, actor, row));
    return asset ? { found: true, asset: publicAsset(asset) } : { found: false, asset: null };
  }

  listAssets(actor) {
    requireActor(actor);
    const db = this.store.snapshot();
    const assets = db.assets.filter((asset) => canReadAsset(db, actor, asset));
    return { assets: assets.map(publicAsset) };
  }

  getAsset(actor, fileUid) {
    requireActor(actor);
    const db = this.store.snapshot();
    const asset = this.assetByUid(db, fileUid);
    if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
    if (!canReadAsset(db, actor, asset)) throw new FileLinkError(403, 'forbidden', 'No read access to this asset');
    const links = db.links.filter((link) => link.assetId === asset.id).map((link) => {
      const entity = findEntity(db, link.entityId);
      return {
        id: link.id, entityId: link.entityId, entityType: entity?.type || '', entityName: entity?.name || '',
        active: link.active, role: link.role, linkedAt: link.linkedAt, unlinkedAt: link.unlinkedAt,
      };
    });
    return { asset: publicAsset(asset), links };
  }

  resolveAsset(actor, fileUid) {
    requireActor(actor);
    const db = this.store.snapshot();
    const asset = this.assetByUid(db, fileUid);
    if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
    if (!canReadAsset(db, actor, asset)) throw new FileLinkError(403, 'forbidden', 'No read access to this asset');
    return { registered: true, allowed: true, asset: publicAsset(asset) };
  }

  contentInfo(actor, fileUid) {
    requireActor(actor);
    const db = this.store.snapshot();
    const asset = this.assetByUid(db, fileUid);
    if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
    if (!canReadAsset(db, actor, asset)) throw new FileLinkError(403, 'forbidden', 'No read access to this asset');
    if (asset.status !== 'ACTIVE') throw new FileLinkError(410, 'asset_retired', 'Asset is retired and content is no longer served');
    const missingMessage = 'File has moved or is missing; no same-name fallback is attempted.';
    try {
      if (asset.sourceType === 'MANAGED_COPY') {
        const { fullPath, stat } = resolveManagedFilePath(this.layout, asset.storedPath);
        return { asset: publicAsset(asset), fullPath, stat };
      }
      const { fullPath, stat } = resolveExistingIndexedFile(this.layout.indexedRoot, asset.relativePath);
      return { asset: publicAsset(asset), fullPath, stat };
    } catch (error) {
      if (error instanceof FileLinkError && ['file_missing', 'indexed_path_escape', 'managed_path_escape'].includes(error.code)) {
        throw new FileLinkError(404, 'file_missing', missingMessage);
      }
      throw error;
    }
  }

  /** Raw access to a file-manager indexed path is denied by default for anonymous users and ungranted members. */
  contentByIndexedPath(actor, relativePath) {
    requireActor(actor);
    const db = this.store.snapshot();
    if (!canReadUnlinkedIndexed(db, actor)) throw new FileLinkError(403, 'forbidden', 'Unlinked indexed files require an explicit global content permission');
    const rel = normalizeRelPath(relativePath);
    try {
      const { fullPath, stat } = resolveExistingIndexedFile(this.layout.indexedRoot, rel);
      return { relativePath: rel, fullPath, stat };
    } catch (error) {
      if (error instanceof FileLinkError && error.code === 'file_missing') {
        throw new FileLinkError(404, 'file_missing', 'File is missing');
      }
      throw error;
    }
  }

  presenceForAsset(layout, asset) {
    const base = { fileUid: asset.fileUid, status: asset.status, exists: false, missing: true, changed: false, retired: false, reason: '' };
    if (asset.status === 'RETIRED') {
      base.retired = true;
      if (asset.quarantinePath) {
        try {
          resolveQuarantineFilePath(layout, asset.quarantinePath);
          base.exists = true;
          base.missing = false;
          base.reason = 'Retired; recoverable quarantine copy exists';
          return base;
        } catch { /* fallthrough */ }
      }
      base.reason = 'Retired; recoverable quarantine copy is not available';
      return base;
    }
    if (asset.sourceType === 'MANAGED_COPY') {
      try {
        const { stat } = resolveManagedFilePath(layout, asset.storedPath);
        base.exists = true;
        base.missing = false;
        base.changed = Number(asset.sizeBytes || 0) > 0 && stat.size !== Number(asset.sizeBytes);
        base.reason = base.changed ? 'Managed copy size differs from registered metadata' : '';
      } catch {
        base.reason = 'File has moved or is missing; no same-name fallback is attempted.';
      }
      return base;
    }
    try {
      const { stat } = resolveExistingIndexedFile(layout.indexedRoot, asset.relativePath);
      base.exists = true;
      base.missing = false;
      base.changed = Number(asset.sizeBytes || 0) > 0 && stat.size !== Number(asset.sizeBytes);
      base.reason = base.changed ? 'Indexed file size differs from registered metadata' : '';
    } catch {
      base.reason = 'File has moved or is missing; no same-name fallback is attempted.';
    }
    return base;
  }

  presence(actor, fileUids = []) {
    requireActor(actor);
    const db = this.store.snapshot();
    const results = {};
    for (const uid of Array.isArray(fileUids) ? fileUids.slice(0, 1000) : []) {
      const asset = this.assetByUid(db, String(uid));
      if (!asset || !canReadAsset(db, actor, asset)) continue;
      results[asset.fileUid] = this.presenceForAsset(this.layout, asset);
    }
    return { results };
  }

  // ------------------------------ covers / links / withdrawal
  setCover(actor, entityId, fileUid) {
    requireActor(actor);
    return this.store.mutate((db) => {
      const entity = findEntity(db, entityId);
      if (!entity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
      if (!canWriteEntity(db, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the entity is required');
      const asset = this.assetByUid(db, fileUid);
      if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
      const link = db.links.find((row) => row.entityId === entityId && row.assetId === asset.id && row.active);
      if (!link) throw new FileLinkError(409, 'not_linked', 'Asset is not actively linked to this entity');
      if (asset.mediaKind !== 'IMAGE') throw new FileLinkError(400, 'image_required', 'Only image assets can be used as a cover');
      if (asset.status !== 'ACTIVE') throw new FileLinkError(409, 'asset_inactive', 'Asset is not active');
      if (entity.coverAssetId === asset.id) return { changed: false, entity: this.entitySummary(db, entity) };
      const previousAssetId = entity.coverAssetId || null;
      entity.coverAssetId = asset.id;
      entity.updatedAt = this.nowIso();
      this.audit(db, actor, previousAssetId ? 'COVER_REPLACE' : 'COVER_SET', { entityId, asset, detail: { previousAssetId } });
      return { changed: true, entity: this.entitySummary(db, entity) };
    });
  }

  unlink(actor, { entityId, fileUid } = {}) {
    requireActor(actor);
    return this.store.mutate((db) => {
      const entity = findEntity(db, entityId);
      if (!entity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
      if (!canWriteEntity(db, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the entity is required');
      const asset = this.assetByUid(db, fileUid);
      if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
      const link = db.links.find((row) => row.entityId === entityId && row.assetId === asset.id && row.active);
      if (!link) throw new FileLinkError(404, 'link_not_found', 'Asset is not linked to this entity');
      const now = this.nowIso();
      link.active = false;
      link.unlinkedAt = now;
      link.unlinkedBy = actor.id;
      this.refreshCoverAfterRemoval(db, entity, asset.id);
      this.audit(db, actor, 'LINK_UNLINK', { entityId, asset, detail: { note: 'Unlink never deletes the asset or original file', role: link.role, sourceType: asset.sourceType } });
      const remaining = db.links.filter((row) => row.assetId === asset.id && row.active).length;
      return { unlinked: true, entity: this.entitySummary(db, entity), asset: publicAsset(asset), remainingActiveLinks: remaining };
    });
  }

  withdraw(actor, { entityId, fileUid } = {}) {
    requireActor(actor);
    const first = this.store.mutate((db) => {
      const entity = findEntity(db, entityId);
      if (!entity) throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
      if (!canWriteEntity(db, actor, entityId)) throw new FileLinkError(403, 'forbidden', 'Write access to the entity is required');
      const asset = this.assetByUid(db, fileUid);
      if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
      if (asset.mediaKind !== 'IMAGE') throw new FileLinkError(400, 'unsupported_withdraw', 'Only image assets support withdraw; use unlink for other files');
      const link = db.links.find((row) => row.entityId === entityId && row.assetId === asset.id && row.active);
      if (!link) throw new FileLinkError(404, 'link_not_found', 'Asset is not linked to this entity');
      const now = this.nowIso();
      link.active = false;
      link.unlinkedAt = now;
      link.unlinkedBy = actor.id;
      this.refreshCoverAfterRemoval(db, entity, asset.id);
      const remaining = db.links.filter((row) => row.assetId === asset.id && row.active).length;
      let action = 'unlink_original_kept';
      let needsQuarantine = false;
      let assetRetracted = false;
      if (remaining > 0) {
        action = 'unlink_keep_copy';
      } else if (asset.sourceType === 'MANAGED_COPY') {
        action = 'retract';
        needsQuarantine = true;
        assetRetracted = true;
        asset.status = 'RETIRED';
        asset.retiredAt = now;
        asset.retiredBy = actor.id;
        asset.retireReason = 'withdrawn';
        asset.updatedAt = now;
      }
      this.audit(db, actor, 'WITHDRAW', { entityId, asset, detail: { action, remainingReferences: remaining, assetRetracted, sourceType: asset.sourceType } });
      const quarantineTarget = (needsQuarantine && asset.status === 'RETIRED')
        ? `trash/${asset.fileUid}/${safeSegment(path.posix.basename(asset.storedPath || asset.fileName), 160) || 'file'}`
        : null;
      return {
        action, assetRetracted, remainingReferences: remaining, needsQuarantine, quarantineTarget,
        entity: this.entitySummary(db, entity), asset: publicAsset(asset), storedPath: asset.storedPath,
      };
    });

    let quarantine = null;
    if (first.needsQuarantine && first.assetRetracted) {
      let moved = false;
      let warning = '';
      try {
        const source = resolveManagedFilePath(this.layout, first.storedPath);
        const dest = resolveQuarantineFilePath(this.layout, first.quarantineTarget, { mustExist: false });
        moveFileSafe(source.fullPath, dest.fullPath);
        moved = true;
      } catch (error) {
        warning = error instanceof Error ? error.message : String(error);
      }
      const confirmed = this.store.mutate((db) => {
        const asset = this.assetByUid(db, fileUid);
        if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
        const quarantinePath = moved ? first.quarantineTarget : null;
        asset.quarantinePath = quarantinePath;
        asset.updatedAt = this.nowIso();
        this.audit(db, actor, 'ASSET_QUARANTINE', { entityId, asset, detail: { moved, quarantinePath, warning: warning || null } });
        return { asset: publicAsset(asset) };
      });
      quarantine = { moved, quarantinePath: moved ? first.quarantineTarget : null, reason: warning || null };
      return {
        action: first.action, assetRetracted: true, needsQuarantine: true, remainingReferences: 0,
        entity: first.entity, asset: confirmed.asset, quarantine,
      };
    }

    return {
      action: first.action, assetRetracted: false, needsQuarantine: false, remainingReferences: first.remainingReferences,
      entity: first.entity, asset: first.asset, quarantine: null,
    };
  }

  restore(actor, fileUid) {
    requireActor(actor);
    if (!actor.isAdmin) throw new FileLinkError(403, 'forbidden', 'Administrator role is required to restore retired assets');
    const db = this.store.snapshot();
    const asset = this.assetByUid(db, fileUid);
    if (!asset) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
    if (asset.status !== 'RETIRED') throw new FileLinkError(409, 'not_retired', 'Asset is not retired');
    if (asset.sourceType !== 'MANAGED_COPY') throw new FileLinkError(409, 'not_restorable', 'Only managed copies can be restored from quarantine');
    if (!asset.quarantinePath || !asset.storedPath) throw new FileLinkError(409, 'not_restorable', 'Asset has no quarantine copy');
    const quarantine = resolveQuarantineFilePath(this.layout, asset.quarantinePath);
    const destination = resolveManagedFilePath(this.layout, asset.storedPath, { mustExist: false });
    moveFileSafe(quarantine.fullPath, destination.fullPath);
    return this.store.mutate((draft) => {
      const row = this.assetByUid(draft, fileUid);
      if (!row) throw new FileLinkError(404, 'asset_not_found', 'Asset not found');
      const fromQuarantinePath = row.quarantinePath;
      row.status = 'ACTIVE';
      row.quarantinePath = null;
      row.retiredAt = null;
      row.retiredBy = null;
      row.retireReason = null;
      row.updatedAt = this.nowIso();
      this.audit(draft, actor, 'ASSET_RESTORE', { asset: row, detail: { fromQuarantinePath, restoredFile: true } });
      return { restoredFile: true, asset: publicAsset(row) };
    });
  }

  rebind(actor, { fromEntityId, toEntityId, fileUids = [] } = {}) {
    requireActor(actor);
    if (!fromEntityId || !toEntityId) throw new FileLinkError(400, 'entity_required', 'fromEntityId and toEntityId are required');
    if (fromEntityId === toEntityId) throw new FileLinkError(400, 'same_entity', 'Source and target entities must differ');
    const uids = [...new Set((Array.isArray(fileUids) ? fileUids : []).map((uid) => String(uid || '').trim()).filter(Boolean))];
    if (!uids.length) throw new FileLinkError(400, 'empty_selection', 'fileUids is required');
    return this.store.mutate((db) => {
      const fromEntity = findEntity(db, fromEntityId);
      const toEntity = findEntity(db, toEntityId);
      if (!fromEntity || !toEntity) throw new FileLinkError(404, 'entity_not_found', 'Source or target entity not found');
      if (!canWriteEntity(db, actor, fromEntityId) || !canWriteEntity(db, actor, toEntityId)) {
        throw new FileLinkError(403, 'forbidden', 'Write access to both entities is required');
      }
      let moved = 0;
      let deduplicated = 0;
      let movedCoverAssetId = null;
      const errors = [];
      const now = this.nowIso();
      for (const fileUid of uids) {
        const asset = this.assetByUid(db, fileUid);
        if (!asset) { errors.push({ fileUid, code: 'asset_not_found' }); continue; }
        const sourceLink = db.links.find((row) => row.entityId === fromEntityId && row.assetId === asset.id && row.active);
        if (!sourceLink) { errors.push({ fileUid, code: 'not_linked_to_source' }); continue; }
        const wasCover = fromEntity.coverAssetId === asset.id;
        if (wasCover) movedCoverAssetId = asset.id;
        sourceLink.active = false;
        sourceLink.unlinkedAt = now;
        sourceLink.unlinkedBy = actor.id;
        const role = asset.mediaKind === 'IMAGE' ? 'IMAGE' : 'FILE';
        let targetLink = db.links.find((row) => row.entityId === toEntityId && row.assetId === asset.id);
        if (!targetLink) {
          targetLink = { id: randomId(), entityId: toEntityId, assetId: asset.id, role, active: true, linkedAt: now, linkedBy: actor.id, unlinkedAt: null, unlinkedBy: null };
          db.links.push(targetLink);
          moved += 1;
        } else if (targetLink.active) {
          deduplicated += 1;
        } else {
          targetLink.active = true;
          targetLink.role = role;
          targetLink.linkedAt = now;
          targetLink.linkedBy = actor.id;
          targetLink.unlinkedAt = null;
          targetLink.unlinkedBy = null;
          moved += 1;
        }
        if (wasCover && asset.mediaKind === 'IMAGE' && !toEntity.coverAssetId) {
          toEntity.coverAssetId = asset.id;
          toEntity.updatedAt = now;
        }
        this.audit(db, actor, 'LINK_REBIND', { entityId: fromEntityId, asset, detail: { fromEntityId, toEntityId, wasCover, role } });
      }
      if (movedCoverAssetId) this.refreshCoverAfterRemoval(db, fromEntity, movedCoverAssetId);
      return { moved, deduplicated, errors, fromEntity: this.entitySummary(db, fromEntity), toEntity: this.entitySummary(db, toEntity) };
    });
  }

  auditList(actor, { entityId = null, limit = 100 } = {}) {
    requireActor(actor);
    const db = this.store.snapshot();
    const take = Math.max(1, Math.min(500, Number(limit) || 100));
    if (!actor.isAdmin) {
      if (!entityId || !canAccessEntity(db, actor, entityId, 'read')) {
        throw new FileLinkError(403, 'forbidden', 'Audit access requires an accessible entity filter or administrator role');
      }
    } else if (entityId && !findEntity(db, entityId)) {
      throw new FileLinkError(404, 'entity_not_found', 'Entity not found');
    }
    const records = db.audits
      .filter((row) => !entityId || row.entityId === entityId)
      .slice()
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, take)
      .map((row) => ({ ...row }));
    return { records, total: records.length };
  }

  grantsSnapshot() {
    return this.store.snapshot().grants;
  }

  hasGlobalPermission(actor, permission) {
    if (!actor || !actor.id) return false;
    return Boolean(actor.isAdmin) || hasGlobalGrant(this.store.snapshot(), actor.id, permission);
  }
}

export { FileLinkError };
