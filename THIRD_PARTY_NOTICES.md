# Third-party notices

## Runtime dependencies

None. `aike-file-link` is implemented using Node.js built-in modules only
(`node:http`, `node:fs`, `node:path`, `node:crypto`, `node:url`, `node:async_hooks`).

## Development dependencies

None. Tests use the built-in `node:test` runner and `node:assert`.

## Runtime requirement

- Node.js >= 20 (LTS). Node.js is a separate project licensed under the MIT License.
  This repository does not bundle Node.js.

## Verification

Run `npm ls --all` in a clean checkout to confirm there are no third-party
packages. The `package.json` intentionally has empty `dependencies` and
`devDependencies` maps.
