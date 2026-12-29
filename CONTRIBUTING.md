# Contributing

Thanks for considering a contribution to `aike-file-link`.

## Ground rules

- Do **not** include real customer data, internal company identifiers, internal
  URLs/ports/paths, credentials, tokens, private keys, database dumps, internal
  screenshots/reports or real engineering/CAD files.
- Every example or test fixture must be synthetic and deterministic.
- Keep the runtime dependency-free (Node.js built-ins only) in v0.x unless a change is
  explicitly discussed and approved.
- Respect the default-deny security model: no implicit grants by name, role or path.
- Do not weaken existing tests to make a change pass; add tests for new behavior.

## Development workflow

```bash
node --version        # Node.js >= 20
npm test              # unit + HTTP integration tests
npm run check         # syntax check for all JS modules
npm run scan:sensitive
npm run demo -- --check

# Optional: load organization-specific private rules kept outside this repository
node scripts/sensitive-scan.mjs --rules /path/to/private-rules.json
# or: FILE_LINK_SENSITIVE_RULES=/path/to/private-rules.json npm run scan:sensitive
```

The scanner always checks all repository files (including itself) with built-in rules for
absolute paths, database connection strings, private keys and well-known token prefixes.
External rules are a JSON array (or `{ "rules": [...] }`) of `{ "id", "pattern", "flags" }`
objects and must never be committed to this repository.

Before opening a change:

1. Describe the problem and the intended contract/API change.
2. Add or update tests under `tests/` using `node:test` and `node:assert/strict`.
3. Update `docs/API.md`, `docs/ARCHITECTURE.md`, `CHANGELOG.md` and both READMEs when
   behavior or setup changes.
4. Run `npm test`, `npm run check`, `npm run scan:sensitive` and confirm all pass.
5. Keep commits focused; avoid committing runtime folders (`.demo-runtime/`, `runtime/`).

## Coding style

- ESM (`"type": "module"`), 2-space indentation, single quotes, semicolons in core modules.
- Small pure helpers in `src/core/`; HTTP concerns stay in `src/server.mjs`.
- Throw `FileLinkError(status, code, message)` for expected client errors.
- Never expose absolute filesystem paths or stack traces in API error responses.
- Use `FileLinkError(403, 'forbidden', ...)` for authorization failures and deny before
  probing whether a protected file exists.

## Commit messages

Use short imperative summaries, for example:

- `feat: add entity grant inheritance`
- `test: cover quarantine restore content policy`
- `docs: clarify default-deny unlinked content`

## Reporting security issues

Please follow [SECURITY.md](SECURITY.md) instead of opening a public issue for
vulnerabilities.

## License

By contributing you agree that your contributions are licensed under the
Apache License 2.0 (see [LICENSE](LICENSE)).
