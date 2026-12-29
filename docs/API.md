# HTTP API (v0.1.0)

Base URL for the local demo: `http://127.0.0.1:8787` (configurable with `PORT` / `HOST`).

All API responses are JSON with a stable envelope:

```json
// success
{ "ok": true, "data": { } }

// error
{ "ok": false, "error": { "code": "forbidden", "message": "..." } }
```

File content endpoints return raw bytes (not JSON). Errors include an HTTP status code.

## Authentication

- Every `/api/*` route except `GET /api/health` requires `Authorization: Bearer <token>`.
- Tokens are HS256-signed strings issued by `npm run token -- --sub <id> [--name <name>] [--roles admin|member] [--ttl 3600]` using `FILE_LINK_TOKEN_SECRET`.
- Passing a token via query string (`token`, `access_token`, `jwt`) is rejected with HTTP 403 `token_in_url_forbidden`.
- Token payload claims: `sub` (principal id), `name`, `roles[]`, `iat`, `exp`. Roles include `admin` or `member`.

## Status codes

| Status | Meaning |
|---|---|
| 200 | Success |
| 400 | Validation error / invalid path / checksum mismatch / invalid JSON |
| 401 | Missing, malformed, tampered or expired token |
| 403 | Authenticated but not permitted (default-deny policy) |
| 404 | Entity/asset/grant/route/file not found (`file_missing` for moved content) |
| 409 | Conflict (`not_linked`, `not_retired`, `not_restorable`) |
| 410 | Retired asset content is no longer served |
| 413 | JSON body > 1 MB or upload > configured limit |
| 500 | Internal error (details are not leaked) |

---

## Public / meta

### `GET /api/health`

No token required.

```json
{ "ok": true, "data": { "status": "ok", "name": "aike-file-link", "version": "0.1.0" } }
```

### `GET /api/me`

Returns the authenticated principal.

```json
{ "ok": true, "data": { "id": "demo-admin", "name": "Demo Admin", "roles": ["admin"], "isAdmin": true } }
```

---

## Entities

### `GET /api/entities`

Returns entities readable by the caller. Admin sees all; a member sees only entities covered by a `read`/`write` grant (including descendant inheritance). Ungranted members receive an empty list.

### `POST /api/entities` (admin)

Create an entity. Body: `{ "type": "part", "name": "DEMO-P001", "parentId": null }`.
Returns the created entity summary (with empty `assets`).

### `GET /api/entities/:id`

Returns `{ entity }` where `entity` includes `id`, `type`, `name`, `parentId`, `coverAssetId`, `coverFileUid`, `assetCount`, `assets[]` (with `isPrimary`, `fileUid`, `fileName`, `sourceType`, `status`, ...), and timestamps.

### `POST /api/entities/:id/cover`

Body: `{ "fileUid": "<uuid>" }`. Requires write access. The asset must be an actively linked active image.
Returns `{ changed, entity }`.

---

## Assets

### `GET /api/assets`

Lists assets readable by the caller. Admin sees all; members see only assets with at least one active link to a readable entity (or all assets if granted global `content:read:unlinked`).

### `POST /api/assets/link-indexed`

Register/link an existing file inside the indexed root **without copying it**. Requires write access on the target entity.

Request:

```json
{ "entityId": "<entity id>", "relativePath": "project-alpha/DEMO-P001_gear-shaft_V1.0.stl", "makePrimary": false }
```

Response:

```json
{
  "ok": true,
  "data": {
    "asset": { "id": "...", "fileUid": "...", "sourceType": "INDEXED", "relativePath": "...", "fileName": "...", "mediaKind": "FILE", "status": "ACTIVE" },
    "entity": { "id": "...", "assetCount": 1, "assets": [ ... ] },
    "linkId": "...", "reusedAsset": false, "reusedLink": false, "coverChanged": false
  }
}
```

- Repeated calls for the same entity/path are idempotent (`reusedAsset`/`reusedLink` true).
- `makePrimary: true` is only valid for images; otherwise HTTP 400 `image_required`.
- Path traversal/absolute paths return 400 `invalid_path`; missing indexed files return 404 `indexed_file_missing` (after authorization).

### `POST /api/assets/import`

Upload bytes as a managed copy and link it to an entity.

Query/headers:

| Parameter | Location | Notes |
|---|---|---|
| `entityId` | query or `x-entity-id` header | Required target entity |
| `fileName` | query or `x-file-name` header (URL-encoded allowed) | Required; sanitized safe file name |
| `sha256` | query or `x-sha256` header | Optional expected SHA-256 (64 hex); mismatch → 400 `checksum_mismatch`, nothing stored |
| `makePrimary` | query or `x-make-primary` header (`1`/`true`) | Optional; images only |
| body | raw bytes | `Content-Type: application/octet-stream`; max `FILE_LINK_MAX_UPLOAD_MB` (default 32 MB) |

Response data: `{ asset, entity, linkId, reusedCopy, reusedLink, coverChanged }`.

- If an active managed copy with the same SHA-256 exists **and the caller can read it**, the existing copy is reused (`reusedCopy: true`) with no new file written.
- Otherwise the bytes are written to `managed/imports/<importId>/<fileName>`.

### `POST /api/assets/lookup`

Body: `{ "sha256": "<64 hex>" }` → `{ found, asset }`. Only returns an active managed copy readable by the caller.

### `POST /api/assets/resolve`

Body: `{ "fileUid": "<uuid>" }` → `{ registered: true, allowed: true, asset }` or 403/404. Does not return content.

### `GET /api/assets/:fileUid`

Returns `{ asset, links[] }` (link history with entity ids/names and active flag). Requires read access.

### `GET /api/assets/:fileUid/content`

Streams the file bytes with `Content-Type` by extension. Requires read access.

- `401` anonymous, `403` no permission, `404 asset_not_found`/`file_missing`, `410 asset_retired`.
- Missing/moved files return 404 `file_missing`; **no same-name fallback**.
- Verified hashes: indexed originals are read in place; managed copies are read from `managed/imports/`.

### `POST /api/assets/presence`

Body: `{ "fileUids": ["...", "..."] }` → `{ results: { "<uid>": { fileUid, status, exists, missing, changed, retired, reason } } }`.
Only readable assets are included. Retired assets report whether a quarantine copy exists.

### `POST /api/assets/:fileUid/withdraw`

Body: `{ "entityId": "<entity id>" }`. Requires write access. Images only (`400 unsupported_withdraw` otherwise).

Response data:

```json
{
  "action": "retract | unlink_keep_copy | unlink_original_kept",
  "assetRetracted": true,
  "needsQuarantine": true,
  "remainingReferences": 0,
  "entity": { "...": "..." },
  "asset": { "...": "..." },
  "quarantine": { "moved": true, "quarantinePath": "trash/<fileUid>/<file>", "reason": null }
}
```

- Other active references remain → `unlink_keep_copy`, copy kept.
- Last reference + managed copy → `retract`; marked `RETIRED`, copy moved to `trash/<fileUid>/<file>`, audit `ASSET_QUARANTINE`.
- Last reference + indexed file → `unlink_original_kept`; asset stays `ACTIVE`, original untouched.

### `POST /api/assets/:fileUid/restore` (admin)

Requires admin role. Moves the quarantine copy back to `managed/imports/<storedPath>` and sets asset `ACTIVE`. Returns `{ restoredFile: true, asset }`. Errors: `409 not_restored` / `not_restorable`, `404 quarantine_file_missing`.

---

## Links

### `POST /api/links/unlink`

Body: `{ "entityId": "...", "fileUid": "..." }`. Requires write access. Deactivates the link, refreshes the entity cover, keeps the asset and physical file. Returns `{ unlinked, entity, asset, remainingActiveLinks }`.

### `POST /api/links/rebind`

Body:

```json
{ "fromEntityId": "...", "toEntityId": "...", "fileUids": ["..."] }
```

Requires write access on both entities. Returns:

```json
{
  "moved": 1,
  "deduplicated": 0,
  "errors": [ { "fileUid": "...", "code": "asset_not_found | not_linked_to_source" } ],
  "fromEntity": { "...": "..." },
  "toEntity": { "...": "..." }
}
```

Cover handling: if the moved asset was the source cover and the target has no cover, it becomes the target cover; the source cover falls back to the next linked image or `null`.

---

## Grants (admin only)

### `GET /api/admin/grants`

Returns `{ grants[] }`.

### `POST /api/admin/grants`

Body: `{ "principalId": "member-1", "scope": "entity", "scopeId": "<entity id>", "permission": "read" | "write" }`
or `{ "principalId": "member-1", "scope": "global", "permission": "content:read:unlinked" }`.

Returns `{ grant, reused }`. Entity grants are inherited by descendants.

### `DELETE /api/admin/grants/:id`

Revokes a grant and audits `GRANT_REVOKE`.

---

## Raw indexed content (default-deny)

### `GET /api/content?path=<relative-path>`

Streams an indexed file by relative path. Requires authentication **and** admin role or global `content:read:unlinked` permission. Without it, members receive 403 even for unlinked files. Path traversal returns 400.

---

## Audit

### `GET /api/audit?entityId=<id>&limit=<1..500>`

- Admin: all events, optional `entityId` filter.
- Member: must provide an `entityId` readable by the caller; otherwise 403.
- Returns events newest first: `{ records: [{ id, at, action, actorId, actorName, entityId, assetId, fileUid, detail }] }`.

Actions: `ENTITY_CREATE`, `ASSET_REGISTER`, `ASSET_INGEST`, `LINK_CREATE`, `LINK_RELINK`, `LINK_UNLINK`, `LINK_REBIND`, `COVER_SET`, `COVER_REPLACE`, `WITHDRAW`, `ASSET_QUARANTINE`, `ASSET_RESTORE`, `GRANT_ADD`, `GRANT_REVOKE`.

---

## Static demo UI

`GET /` serves `public/index.html` (public). The UI keeps the bearer token in memory only, performs local drag/drop/Ctrl+V previews with `URL.createObjectURL`, and uploads only after **Save & link** is clicked. **Cancel** revokes object URLs without any request.
