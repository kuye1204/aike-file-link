# Security Policy

## Reporting a vulnerability

If you discover a security issue, please report it privately to the project
maintainers before public disclosure. Include:

- affected version/commit,
- reproduction steps or a minimal proof of concept using synthetic data only,
- impact assessment (confidentiality, integrity, availability),
- any suggested mitigation.

Do not include real customer data, production credentials or private file contents in
reports or reproduction fixtures.

## Security expectations for v0.1.0

- **Default deny**: anonymous requests to all functional `/api/*` routes return 401.
  An authenticated member with no grants gets 403 (or empty lists only).
- **No tokens in URLs**: `token`, `access_token` and `jwt` query parameters are rejected
  with 403. Use the `Authorization: Bearer` header.
- **Explicit grants only**: entity `read`/`write` grants (inherited by descendants) and
  the global `content:read:unlinked` grant for unlinked content. There is no implicit
  access by name, similarity or entity type.
- **Unlinked content**: readable only by admins or principals with the explicit global
  `content:read:unlinked` permission.
- **Path safety**: indexed and managed paths are relative and confined to their
  configured roots; `..`, drive letters, absolute paths, NUL bytes and symlink escapes
  are rejected.
- **Content protection**: content endpoints re-check authorization on every request;
  retired assets return 410; missing files return 404 with no same-name fallback.
- **Upload limits**: raw uploads are bounded by `FILE_LINK_MAX_UPLOAD_MB` (default 32 MB)
  and JSON bodies by 1 MB.
- **Token integrity**: HS256 signatures are verified with constant-time comparison;
  tokens with invalid signatures or past `exp` are rejected with 401.
- **Error hygiene**: API errors do not include stack traces or absolute filesystem paths.

## Deployment hardening recommendations

- Use a random secret of at least 32 bytes; keep `FILE_LINK_TOKEN_SECRET` out of source
  control and rotate it to invalidate existing tokens.
- Keep `HOST=127.0.0.1` unless running behind an authenticated TLS reverse proxy.
- Use short token TTLs and integrate with your identity provider via a token issuer.
- Run with a dedicated low-privilege operating-system account; grant only the required
  read access to the indexed root and write access to the data directory.
- Back up the data directory (including `store.json`, `managed/imports/` and
  `managed/trash/`) as one consistent unit if you need restore capability; v0.1.0 does
  not implement backup automation.
- The JSON document store is single-process; do not expose multiple writers or run
  multiple instances against the same data directory.
- Consider malware scanning and content-type validation in front of uploads for
  internet-facing deployments (not included in v0.1.0).
- Review grants periodically (`GET /api/admin/grants`); revoke unused principals.

## Out of scope for v0.1.0

- Denial-of-service protection, rate limiting, account lockout, CAPTCHA.
- User login/password storage, MFA, OAuth/OIDC integration.
- Antivirus/content disarm, image sanitization, watermarking.
- Encryption at rest (use operating-system/full-disk encryption as appropriate).
