# Architecture

## 1. Goals and non-goals

**Goals (v0.1.0)**

- Link files to arbitrary business entities with durable identifiers, never by display name.
- Let callers associate existing read-only indexed files *in place* or import copies into managed storage.
- Provide content-hash dedupe, idempotent linking, cover/primary image handling, recoverable withdrawal and wrong-attribution correction.
- Default to denying access: anonymous and ungranted principals receive no file/link metadata or content.
- Keep the implementation dependency-free (Node.js built-ins only) and easy to embed or replace.

**Non-goals**

- No UI framework, database server, object storage, virus scanner, thumbnail pipeline or CAD renderer.
- No internal business permissions/roles, pricing logic, workflow/approval engine or customer-specific features.
- No multi-node/multi-writer deployment in v0.1.0.

## 2. Modules

| Module | Responsibility |
|---|---|
| `src/core/auth.mjs` | HS256 token signing/verifying (header/payload/signature base64url, `timingSafeEqual`), expiry check. |
| `src/core/policy.mjs` | Pure default-deny authorization checks: entity read/write (ancestor inheritance), asset readability, unlinked-content global permission. |
| `src/core/service.mjs` | Domain operations and invariants. Uses a draft/commit `FileLinkStore` mutation and filesystem moves for quarantine/restore. |
| `src/core/store.mjs` | Atomic JSON document store (`store.json`), deep-cloned draft mutations, commit only on success. |
| `src/core/storage.mjs` | Safe relative-path normalization, root confinement (`path.relative`, `realpath`), traversal/symlink escape rejection, imports/trash moves. |
| `src/core/synthetic.mjs` | Deterministic synthetic workspace generator (ASCII STL, placeholder STEP/PRT/PDF, SVG, text) + manifest hashes. |
| `src/core/util.mjs` | Text cleaning, hashing, extension/media kind detection, safe segments, path helpers. |
| `src/server.mjs` | Node `http` server, routing, bearer authentication, JSON/raw-body parsing, streaming, static demo UI, CLI entry. |
| `public/` | Zero-framework demo UI: in-memory token, local drag/paste preview, explicit Save & link / Cancel. |

## 3. Data model

Stored in one JSON document (`store.json`) for v0.1.0:

```text
Entity   { id, type, name, parentId, coverAssetId, createdAt, updatedAt }
Asset    { id, fileUid, sourceType: INDEXED|MANAGED_COPY,
           relativePath, storedPath, fileName, ext, mediaKind: IMAGE|FILE,
           sizeBytes, mtime, sha256, status: ACTIVE|RETIRED,
           quarantinePath, createdAt, updatedAt, retiredAt, retiredBy, retireReason, createdBy }
Link     { id, entityId, assetId, role: IMAGE|FILE, active,
           linkedAt, linkedBy, unlinkedAt, unlinkedBy }
Audit    { id, at, action, actorId, actorName, entityId, assetId, fileUid, detail }
Grant    { id, principalId, scope: entity|global, scopeId, permission, createdAt, createdBy }
```

Key invariants:

- `asset.id` and `asset.fileUid` are immutable UUIDs. Links reference `asset.id`; external APIs address assets by `fileUid`.
- An entity has at most one active link per asset; re-linking an inactive pair reactivates that row (no unbounded link rows).
- Paths stored in the database are relative (`relativePath` inside the read-only indexed root, or `storedPath` inside `managed/imports`). Absolute roots are configuration only.
- Only `IMAGE` assets can be covers or use `withdraw`; non-images use `unlink`.
- Retiring only applies to managed copies after the last active link is withdrawn. Indexed originals are never removed or retired by withdrawal.

## 4. Storage layout

```text
<data-dir>/
  store.json                  # atomic JSON document
  managed/
    imports/<importId>/<file> # managed copies (source files are never written here)
    trash/<fileUid>/<file>    # recoverable quarantine for withdrawn managed images
<indexed-root>/               # read-only root for existing files; never modified by the service
```

`createLayout()` creates the data directories. Path resolution rejects absolute paths, drive letters, `..`, NUL bytes, reserved names and symlink escapes outside the configured roots.

## 5. Core flows

### 5.1 Link an indexed file (no copy)

`POST /api/assets/link-indexed` → `service.linkIndexed`

1. Authorize the actor for `write` on the target entity **before** probing the indexed path.
2. Resolve and stat the relative path inside `indexedRoot` (reject traversal/symlink escapes).
3. Reuse an existing `INDEXED` asset for the same normalized relative path, or create a new one (`fileUid`, size, mtime, media kind).
4. Upsert the entity↔asset link (idempotent). Audit `ASSET_REGISTER`, `LINK_CREATE`/`LINK_RELINK`.
5. If an image and `makePrimary` or no cover yet, set the cover and audit `COVER_SET`/`COVER_REPLACE`.

### 5.2 Import a managed copy with SHA-256 dedupe

`POST /api/assets/import` → `service.importManaged`

1. Authorize `write` on the target entity; validate/sanitize file name; reject non-image `makePrimary`.
2. Hash the received bytes with SHA-256; validate optional expected checksum (`checksum_mismatch` = 400, nothing written).
3. Search active `MANAGED_COPY` assets with the same hash **that the actor can read**; reuse if found (`reusedCopy: true`, no filesystem write).
4. Otherwise write `<importId>/<safeName>` under `managed/imports/` and create the asset; audit `ASSET_INGEST`.
5. Link to the entity, set cover per image rules, return the public asset and entity summary. If a DB mutation fails after a file write, the new file is removed.

### 5.3 Cover / primary image

- First linked image on an entity without a cover becomes the cover automatically.
- `POST /api/entities/:id/cover` changes the cover to another actively linked active image asset; non-images → `image_required` (400); unlinked → `not_linked` (409).
- Removing/unlinking/moving the current cover selects the most recently linked remaining active image, or `null`.

### 5.4 Withdraw and restore

`POST /api/assets/:fileUid/withdraw` (images only)

| Situation | `action` | Asset state | Physical file |
|---|---|---|---|
| Other active links remain | `unlink_keep_copy` | `ACTIVE` | Managed copy stays in `imports/` |
| Last active link + `MANAGED_COPY` | `retract` | `RETIRED` | Moved to `trash/<fileUid>/<file>`; quarantined and confirmed in audit |
| Last active link + `INDEXED` | `unlink_original_kept` | `ACTIVE` | Original untouched |

`POST /api/assets/:fileUid/restore` (admin only) validates the quarantine path, moves the copy back to `imports/<storedPath>`, reactivates the asset (`ACTIVE`) and audits `ASSET_RESTORE`. Retired assets return 410 on content access.

### 5.5 Unlink and rebind

- `unlink` deactivates the entity↔asset link; the asset and the physical original/copy are kept. Cover fallback applies.
- `rebind` accepts `fromEntityId`, `toEntityId`, `fileUids[]`; requires write on both entities. For each asset: deactivate source link, activate/insert target link (dedupe when already linked there), propagate cover if the moved asset was the source cover and target has no cover, then refresh source cover. Per-file errors are returned in `errors[]`.

### 5.6 Presence and missing-file handling

`presence` stats the registered indexed path or managed stored path. If missing:

- `exists=false`, `missing=true`, reason explains that **no same-name fallback is attempted**;
- content endpoints return `404 file_missing`;
- no other same-name file is ever substituted or automatically linked.

If size differs from metadata, `changed=true` with a review reason. Retired assets report `retired=true` and whether a quarantine copy exists.

## 6. Authorization model (default deny)

| Caller | Result |
|---|---|
| Anonymous / invalid / expired token | 401 for every `/api/*` except public `GET /api/health` |
| Member, no grants | 200 with empty entity/asset lists; 403 on every entity/asset/content/audit/write operation |
| Member with entity `read` (ancestor-inherited) | Read entity, list readable entities/assets, read linked asset content & metadata, read audit for that entity |
| Member with entity `write` (ancestor-inherited) | Above + link-indexed, import, cover, unlink, withdraw, rebind between writable entities |
| Member with global `content:read:unlinked` | Read raw indexed content and registered assets with **no active link** |
| `admin` role | Manage entities/grants, access all assets/audit, restore retired copies |

Raw indexed content (`GET /api/content?path=...`) is denied for members by default (403) and requires the global unlinked permission (or admin).

## 7. Audit actions

`ENTITY_CREATE`, `ASSET_REGISTER`, `ASSET_INGEST`, `LINK_CREATE`, `LINK_RELINK`, `LINK_UNLINK`, `LINK_REBIND`, `COVER_SET`, `COVER_REPLACE`, `WITHDRAW`, `ASSET_QUARANTINE`, `ASSET_RESTORE`, `GRANT_ADD`, `GRANT_REVOKE`.

Every record contains `at`, `action`, actor id/name, optional `entityId`/`assetId`/`fileUid`, and a `detail` object. Records are append-only in the document.

## 8. Extension points

- **Storage**: replace `FileLinkStore` with a transactional database repository; keep `FileLinkService` semantics.
- **Identity**: replace CLI-issued HS256 tokens with an external identity provider; feed the same `{ id, name, roles, isAdmin }` actor shape.
- **Entity types**: `type` is a free-form string; build customer/project/part hierarchies using `parentId`.
- **Permissions**: grants are generic `(principalId, scope, permission)` rows; add roles/policies in your gateway if needed.
- **Frontend**: `public/` is a minimal demo; swap in your own UI against the documented HTTP API.
