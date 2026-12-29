# Extraction Notes

This repository is an independent, dependency-free implementation of a generic
file-to-entity linking pattern. It contains no organization-specific code, business UI,
customer data, deployment scripts, credentials or real engineering files.

## Mapping from approved open-source candidates

| Candidate | Extracted/implemented in | Genericization notes |
|---|---|---|
| OS-01 Persistent ID linking model + REST contract | `src/core/service.mjs`, `src/core/policy.mjs`, `src/server.mjs`, `docs/API.md` | Entities have free-form `type`, `name`, `parentId`; associations use UUIDs `entity.id` / `asset.fileUid` rather than names. |
| OS-02 SHA-256 dedupe and managed-copy reuse | `service.importManaged`, `service.lookupBySha`, `/api/assets/import`, `/api/assets/lookup` | Reuse only occurs for active managed copies readable by the caller. Same-name uploads are not deduped by name. |
| OS-03 Recoverable withdrawal of managed copies | `service.withdraw`, `service.restore`, `storage.mjs` | Generic `IMAGE`/cover semantics (not domain-specific); reference counting keeps copies while other links exist; the last reference moves content to `trash/<fileUid>/`; admin restore verifies path containment. |
| OS-04 Missing/moved file detection, no same-name fallback | `service.presence`, `service.contentInfo`, `storage.mjs` | Paths are relative and rooted explicitly; missing files return `file_missing` with an explicit no-fallback reason; symlink escapes are rejected via `realpath` checks. |
| OS-05 Append-only audit model | `service.audit`, `auditList`, `store.json.audits` | Generic action names (`LINK_CREATE`, `LINK_UNLINK`, `LINK_REBIND`, `COVER_*`, `WITHDRAW`, `ASSET_*`, `GRANT_*`). |
| OS-06 Local drag/paste preview + Save & link / Cancel | `public/index.html`, `public/demo.js`, `public/style.css` | Vanilla JS, zero framework; token kept in memory; local `URL.createObjectURL` preview; explicit save triggers SHA-256 + raw upload; Cancel revokes URLs with no request. |
| OS-07 Bearer token + per-request permission checks for protected content | `src/core/auth.mjs`, `src/core/policy.mjs`, `src/server.mjs` | Generic HS256 token issuer/verifier; tokens in URLs rejected; default-deny policy; unlinked raw indexed files are denied by default. |
| OS-08 Synthetic fixture generator | `src/core/synthetic.mjs`, `scripts/generate-demo.mjs`, `demo/` | Deterministic neutral names (`DEMO-P001`, `project-alpha`), ASCII STL geometry, clearly labelled placeholder STEP/PRT/PDF, SVG screenshots and manifest hashes. |

## Deliberately excluded

- Organization-specific business UI, pages and branding.
- Organization-specific user roles, member assignment rules and business permission models.
  This module uses generic explicit grants (`read`, `write`, global `content:read:unlinked`) and an `admin` token role only.
- Organization-specific database schemas, backups and production startup scripts.
- Absolute paths, internal network addresses/ports, accounts, credentials, tokens and acceptance artifacts.
- Pricing/quotation algorithms, approval flows, AI auto-filing and real engineering data.

## Security hardening applied

- Anonymous access to all functional `/api/*` routes returns 401.
- Tokens in URLs (`token`, `access_token`, `jwt`) are rejected with 403.
- Non-admin members start with no permissions; no implicit name-based grants.
- Unlinked indexed files and registered assets with zero active links require the explicit global `content:read:unlinked` grant for members.
- Path normalization rejects absolute paths, drive letters, traversal and NUL bytes; resolved symlinks must stay inside their configured roots.
- Uploaded bytes are limited by `FILE_LINK_MAX_UPLOAD_MB`; JSON body limited to 1 MB.
- Error responses do not leak absolute filesystem paths or stack traces.
- Managed copies live under a separate data directory; indexed files are read-only and never modified.

## Known extraction limits

- This standalone kit uses a single-process JSON document store so it runs with zero external
  services and zero npm dependencies. Replace `FileLinkStore` with a database repository for
  production workloads and add appropriate security hardening.
- CAD rendering and PDF preview belong to separate UI concerns and are not included. The demo
  UI only previews images and lists other file types; STEP/PRT/PDF demo files are placeholders.
