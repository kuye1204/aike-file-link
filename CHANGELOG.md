# Changelog

All notable changes to this project are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-30

### Added

- Persistent entity/asset model with UUID identity (`entity.id`, `fileUid`) and explicit parent hierarchy.
- Indexed file linking in place (read-only indexed root, no copy) with idempotent repeat behavior.
- Managed copy import with SHA-256 dedupe, optional expected checksum validation and upload size limit.
- Cover/primary image management (`setCover`, automatic first image, fallback when removed/moved).
- Recoverable withdrawal for images with reference counting, quarantine under `managed/trash/<fileUid>/` and admin restore.
- Wrong-attribution correction (`rebind`) with dedupe, cover propagation and per-file errors.
- Missing/moved file detection with explicit `file_missing` responses and no same-name fallback.
- Default-deny authorization: bearer tokens required for all functional API routes; explicit entity/global grants; unlinked content requires `content:read:unlinked`.
- Append-only audit trail covering entity, asset, link, cover, withdraw, quarantine, restore, rebind and grant actions.
- Zero-dependency HTTP server, static demo UI (local drag/drop/Ctrl+V preview + Save & link / Cancel).
- Deterministic synthetic workspace generator and committed synthetic `demo/` data.
- Unit and HTTP integration tests using `node:test`; syntax check and sensitive-information scan scripts.
- Documentation: English and Chinese READMEs, architecture, API reference, extraction notes, contribution and security guides.

### Known limitations

- Single-process JSON document store; not designed for multi-instance or high-concurrency production use.
- Uploads are buffered in memory up to the configured limit.
- Demo UI has no dedicated audit page and only previews images.
- Synthetic STEP/PRT/PDF demo files are archive placeholders, not validated CAD documents.
