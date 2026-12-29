# aike-file-link

**Version 0.1.0 · Apache-2.0**

A small, dependency-free Node.js toolkit for attaching files to arbitrary business
entities with **stable identifiers**, **idempotent links**, **content-hash dedupe**,
**recoverable withdrawal**, **default-deny access control** and an **append-only audit trail**.

The project is an independent, generic extraction of a file-linking concept. It ships no
internal business UI, no customer data, no proprietary algorithms and no third-party
runtime packages. Every example file is synthetic and generated locally.

中文文档：[README.zh-CN.md](README.zh-CN.md)

---

## Features

| Area | What it does |
|---|---|
| Persistent identity | Every business entity and every file asset has a stable UUID (`entity.id`, `fileUid`). Links never rely on names. |
| Indexed files (no copy) | Link an existing file under a read-only `indexedRoot` in place; the original file is never copied, touched or deleted. |
| Managed copies (import) | Upload bytes to create a managed copy under `managed/imports/`. Source files stay untouched. |
| SHA-256 dedupe | Re-uploading identical content reuses the existing active managed copy (`reusedCopy: true`) instead of writing another copy. |
| Indexed + managed coexistence | A single content entity can link either indexed files or managed copies to many entities. |
| Covers / primary image | Image assets can be set as the entity cover; removing or moving a cover selects the next linked image. |
| Withdraw + restore | Withdrawing an image checks other references. Only the last reference retires a managed copy into `managed/trash/<fileUid>/`. Admins can restore it. |
| Wrong-attribution correction | `rebind` moves links between entities atomically per file, with dedupe and audit. |
| Missing-file detection | If a file moves or disappears, presence reports `missing` and content returns `file_missing`. There is **no same-name fallback**. |
| Default-deny access | Anonymous requests are rejected. Members start with zero permissions; explicit entity or global grants are required. Unlinked files are denied unless a global permission is granted. |
| Audit trail | Append-only events for entity, asset, link, cover, withdraw, quarantine, restore, rebind and grant actions. |
| Synthetic demo | Deterministic generator (ASCII STL, placeholder STEP/PRT/PDF, SVG images, text) and a zero-framework demo UI with local preview + “Save & link” / “Cancel”. |

---

## Quick start

Requirements: **Node.js >= 20** (built-in modules only; no `npm install` needed).

```bash
node --version

# Run all unit + HTTP tests (uses the built-in node:test runner)
npm test

# Syntax check, synthetic generator and repository sensitive scan
npm run check
npm run synthetic
npm run scan:sensitive
```

### Run the local demo (synthetic data)

```bash
# Initialize demo data/tokens without listening (quick sanity check)
npm run demo -- --check

# Start the demo server (defaults to 127.0.0.1:8787; prints admin/member tokens)
npm run demo
```

Open `http://127.0.0.1:8787/`, paste a printed token into the **Bearer token** field,
choose an entity, drop files or press `Ctrl+V` to preview locally, then click
**Save & link** (or **Cancel**). Nothing is uploaded before you confirm.

The demo seeds a customer → project → part hierarchy with a few synthetic files and
grants the `demo-member` token access only to one project; another project and all
unlinked files stay denied.

### Run the API server directly

```bash
# Generate a secret locally; keep it out of source control
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"

export FILE_LINK_TOKEN_SECRET="<paste-secret>"
export PORT=8787
export HOST=127.0.0.1
export FILE_LINK_DATA_DIR=./runtime/data
export FILE_LINK_INDEXED_ROOT=./runtime/indexed

# Issue a token (prints only the token)
npm run token -- --sub admin --name Admin --roles admin --ttl 3600
npm start
```

Call `GET /api/health` to check the server. See [docs/API.md](docs/API.md) for all endpoints.

---

## Security model in one minute

- `GET /api/health` and the static demo page are public.
- **All other `/api/*` routes require `Authorization: Bearer <token>`**; tokens in URLs are rejected with 403.
- A token has roles. `admin` can manage entities/grants and access all data.
- A non-admin member has **no permissions by default**. Grants are explicit:
  - `read` on an entity (inherited by descendants) → read entity, linked assets, content, entity audit
  - `write` on an entity (inherited) → link, import, cover, unlink, withdraw, rebind
  - global `content:read:unlinked` → read unlinked indexed files and assets that currently have no active link
- If an asset has no active links, non-admin access is denied unless the global permission exists.
- Tokens are HS256-signed with the configured secret; expired/tampered tokens return 401.
- Never run with a weak/short secret (minimum 16 characters is enforced, use 32+ random bytes in practice).
- See [SECURITY.md](SECURITY.md) for reporting and hardening guidance.

> **This project is not suitable for production deployment without additional security hardening.**
> It uses a single-process JSON document store, in-memory upload buffering (default 32 MB limit),
> a shared-secret bearer token issuer and a minimal demo UI. Review [SECURITY.md](SECURITY.md)
> before exposing it to any untrusted network.

---

## Repository layout

```text
src/
  core/
    auth.mjs        HS256 token signing/verification
    errors.mjs      FileLinkError(status, code, message)
    policy.mjs      default-deny authorization helpers
    service.mjs     entity/asset/link/cover/withdraw/restore/rebind/audit logic
    storage.mjs     safe path resolution, imports/trash moves
    store.mjs       atomic JSON document store (single process)
    synthetic.mjs   deterministic synthetic workspace generator
    util.mjs        paths, hashing, media kinds
  server.mjs        HTTP server + CLI (Node built-ins only)
public/             demo UI (local preview, explicit save/cancel)
scripts/            token issuer, demo launcher, demo generator, syntax/sensitive checks
tests/              node:test unit + HTTP integration tests
docs/               architecture, API, extraction notes
demo/               committed synthetic demo workspace + manifest
```

---

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — model, flows, storage layout, permission matrix, extension points
- [docs/API.md](docs/API.md) — endpoints, request/response shapes, status codes, examples
- [docs/EXTRACTION-NOTES.md](docs/EXTRACTION-NOTES.md) — how the generic modules were extracted and sanitized
- [CHANGELOG.md](CHANGELOG.md) — release history
- [CONTRIBUTING.md](CONTRIBUTING.md) — development and review workflow
- [SECURITY.md](SECURITY.md) — vulnerability reporting and security expectations
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) — dependency and license summary

---

## Known limitations (v0.1.0)

- Storage is a single-process JSON document (`store.json`) with synchronous filesystem
  writes. It is suitable for local tools, demos and embedding only; it is **not** suitable
  for production deployment without additional security hardening, and is not a
  multi-instance or high-concurrency database. Replace the store/service persistence
  layer and add authentication/rate-limiting/monitoring hardening for production use.
- Uploads are buffered in memory up to `FILE_LINK_MAX_UPLOAD_MB` (default 32 MB).
- No ranged downloads, resumable uploads, virus scanning, image thumbnailing or CAD rendering
  are included. The demo UI previews images and lists other file types.
- No user directory or login UI is included; tokens are issued via CLI/your own identity
  provider. Token revocation is implicit via expiry or secret rotation (short TTL recommended).
- The audit list endpoint requires an admin token or a readable `entityId` filter for members.
- There is no UI page dedicated to viewing audit events in the demo (the demo shows recent
  events for admins; the API is the source of truth).
- Synthetic STEP/PRT/PDF demo files are placeholders for archive/demo purposes, not
  validated engineering/CAD documents.

---

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).


Demo runs create fresh subdirectories under --runtime (default .demo-runtime). The generator uses a new directory by default. Custom --out must be empty. Existing manifests are never overwritten. Remove unneeded generated directories manually.
