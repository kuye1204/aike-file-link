import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileLinkError } from './core/errors.mjs';
import { bearerFromAuthorizationHeader, verifyToken } from './core/auth.mjs';
import { FileLinkService } from './core/service.mjs';
import { createLayout } from './core/storage.mjs';
import { FileLinkStore } from './core/store.mjs';
import { isInside } from './core/util.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')).version;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const JSON_LIMIT = 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.bmp': 'image/bmp', '.gif': 'image/gif',
  '.pdf': 'application/pdf', '.stl': 'model/stl', '.step': 'application/step', '.stp': 'application/step',
  '.prt': 'application/octet-stream', '.dwg': 'application/octet-stream', '.dxf': 'application/octet-stream', '.zip': 'application/zip',
};

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function fail(res, error) {
  if (error instanceof FileLinkError) {
    const body = { ok: false, error: { code: error.code, message: error.message } };
    if (error.details !== undefined) body.error.details = error.details;
    return sendJson(res, error.status, body);
  }
  return sendJson(res, 500, { ok: false, error: { code: 'internal_error', message: 'Internal server error' } });
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > JSON_LIMIT) throw new FileLinkError(413, 'payload_too_large', 'JSON payload exceeds 1 MB');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw new FileLinkError(400, 'invalid_json', 'Request body must be a JSON object');
  }
}

async function readBinaryBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) { tooLarge = true; continue; }
    chunks.push(chunk);
  }
  if (tooLarge) throw new FileLinkError(413, 'payload_too_large', `Upload exceeds the ${maxBytes} byte limit`);
  return Buffer.concat(chunks);
}

function streamFile(res, fullPath, fileName, stat, method = 'GET') {
  const headers = {
    'content-type': MIME[path.extname(fileName).toLowerCase()] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.basename(fileName))}`,
  };
  res.writeHead(200, headers);
  if (method === 'HEAD') { res.end(); return; }
  fs.createReadStream(fullPath).on('error', () => res.destroy()).pipe(res);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed' } });
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return sendJson(res, 400, { ok: false, error: { code: 'bad_request', message: 'Bad path' } }); }
  if (decoded.includes('\0')) return sendJson(res, 400, { ok: false, error: { code: 'bad_request', message: 'Bad path' } });
  const relative = decoded === '/' ? '/index.html' : decoded;
  let filePath = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (!isInside(PUBLIC_DIR, filePath)) return sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Not found' } });
  try {
    let stat = fs.statSync(filePath);
    if (stat.isDirectory()) { filePath = path.join(filePath, 'index.html'); stat = fs.statSync(filePath); }
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(filePath).toLowerCase();
    const headers = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    };
    if (ext === '.html') {
      headers['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
      headers['x-frame-options'] = 'DENY';
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
  } catch {
    sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'Not found' } });
  }
}

export function createFileLinkServer({ dataDir, indexedRoot, tokenSecret, maxUploadBytes = 32 * 1024 * 1024, now } = {}) {
  if (typeof tokenSecret !== 'string' || tokenSecret.length < 16) throw new Error('tokenSecret must be at least 16 characters');
  if (!Number.isFinite(maxUploadBytes) || maxUploadBytes <= 0) throw new Error('maxUploadBytes must be positive');
  const layout = createLayout({ dataDir, indexedRoot });
  const store = new FileLinkStore({ dbFile: layout.dbFile, now });
  const service = new FileLinkService({ store, layout, now });

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

    if (url.searchParams.has('token') || url.searchParams.has('access_token') || url.searchParams.has('jwt')) {
      return sendJson(res, 403, { ok: false, error: { code: 'token_in_url_forbidden', message: 'Do not pass tokens in URLs; use the Authorization header' } });
    }
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, data: { status: 'ok', name: 'aike-file-link', version: APP_VERSION } });
    }

    // Everything below requires a valid bearer token. Anonymous access is denied by default.
    const token = bearerFromAuthorizationHeader(req.headers.authorization);
    if (!token) throw new FileLinkError(401, 'auth_required', 'A bearer token is required');
    const actor = verifyToken(token, tokenSecret, now ? { nowSeconds: Math.floor(new Date(now()).getTime() / 1000) } : undefined);

    if (req.method === 'GET' && pathname === '/api/me') {
      return sendJson(res, 200, { ok: true, data: { id: actor.id, name: actor.name, roles: actor.roles, isAdmin: actor.isAdmin } });
    }

    // Admin grants
    if (pathname === '/api/admin/grants') {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, data: service.listGrants(actor) });
      if (req.method === 'POST') return sendJson(res, 200, { ok: true, data: service.createGrant(actor, await readJsonBody(req)) });
      return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed' } });
    }
    const grantMatch = /^\/api\/admin\/grants\/([^/]+)$/.exec(pathname);
    if (grantMatch && req.method === 'DELETE') {
      return sendJson(res, 200, { ok: true, data: service.revokeGrant(actor, decodeURIComponent(grantMatch[1])) });
    }

    // Entities
    if (pathname === '/api/entities') {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, data: service.listEntities(actor) });
      if (req.method === 'POST') return sendJson(res, 200, { ok: true, data: service.createEntity(actor, await readJsonBody(req)) });
      return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed' } });
    }
    const coverMatch = /^\/api\/entities\/([^/]+)\/cover$/.exec(pathname);
    if (coverMatch && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.setCover(actor, decodeURIComponent(coverMatch[1]), body.fileUid) });
    }
    const entityMatch = /^\/api\/entities\/([^/]+)$/.exec(pathname);
    if (entityMatch && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, data: service.getEntity(actor, decodeURIComponent(entityMatch[1])) });
    }

    // Assets
    if (pathname === '/api/assets') {
      if (req.method === 'GET') return sendJson(res, 200, { ok: true, data: service.listAssets(actor) });
      return sendJson(res, 405, { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed' } });
    }
    if (pathname === '/api/assets/lookup' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.lookupBySha(actor, body.sha256) });
    }
    if (pathname === '/api/assets/resolve' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.resolveAsset(actor, body.fileUid) });
    }
    if (pathname === '/api/assets/presence' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.presence(actor, body.fileUids) });
    }
    if (pathname === '/api/assets/link-indexed' && req.method === 'POST') {
      return sendJson(res, 200, { ok: true, data: service.linkIndexed(actor, await readJsonBody(req)) });
    }
    if (pathname === '/api/assets/import' && req.method === 'POST') {
      const entityId = String(url.searchParams.get('entityId') || req.headers['x-entity-id'] || '');
      let fileName = String(url.searchParams.get('fileName') || '');
      if (!fileName && req.headers['x-file-name']) {
        try { fileName = decodeURIComponent(String(req.headers['x-file-name'])); } catch { fileName = String(req.headers['x-file-name']); }
      }
      const makePrimary = ['1', 'true', 'yes'].includes(String(url.searchParams.get('makePrimary') || req.headers['x-make-primary'] || '').toLowerCase());
      const expectedSha256 = String(url.searchParams.get('sha256') || req.headers['x-sha256'] || '') || null;
      const bytes = await readBinaryBody(req, maxUploadBytes);
      return sendJson(res, 200, { ok: true, data: service.importManaged(actor, { entityId, fileName, bytes, expectedSha256, makePrimary }) });
    }

    const contentMatch = /^\/api\/assets\/([^/]+)\/content$/.exec(pathname);
    if (contentMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const { asset, fullPath, stat } = service.contentInfo(actor, decodeURIComponent(contentMatch[1]));
      return streamFile(res, fullPath, asset.fileName, stat, req.method);
    }
    const withdrawMatch = /^\/api\/assets\/([^/]+)\/withdraw$/.exec(pathname);
    if (withdrawMatch && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.withdraw(actor, { entityId: body.entityId, fileUid: decodeURIComponent(withdrawMatch[1]) }) });
    }
    const restoreMatch = /^\/api\/assets\/([^/]+)\/restore$/.exec(pathname);
    if (restoreMatch && req.method === 'POST') {
      return sendJson(res, 200, { ok: true, data: service.restore(actor, decodeURIComponent(restoreMatch[1])) });
    }
    const assetMatch = /^\/api\/assets\/([^/]+)$/.exec(pathname);
    if (assetMatch && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, data: service.getAsset(actor, decodeURIComponent(assetMatch[1])) });
    }

    // Links
    if (pathname === '/api/links/unlink' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.unlink(actor, { entityId: body.entityId, fileUid: body.fileUid }) });
    }
    if (pathname === '/api/links/rebind' && req.method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: service.rebind(actor, { fromEntityId: body.fromEntityId, toEntityId: body.toEntityId, fileUids: body.fileUids }) });
    }

    // Raw indexed content: default-deny even for unlinked files.
    if (pathname === '/api/content' && (req.method === 'GET' || req.method === 'HEAD')) {
      const relativePath = String(url.searchParams.get('path') || '');
      const { fullPath, stat } = service.contentByIndexedPath(actor, relativePath);
      return streamFile(res, fullPath, relativePath, stat, req.method);
    }

    if (pathname === '/api/audit' && req.method === 'GET') {
      const entityId = url.searchParams.get('entityId') || null;
      const limit = url.searchParams.get('limit') || 100;
      return sendJson(res, 200, { ok: true, data: service.auditList(actor, { entityId, limit }) });
    }

    return sendJson(res, 404, { ok: false, error: { code: 'not_found', message: 'API route not found' } });
  }

  const server = http.createServer((req, res) => {
    Promise.resolve()
      .then(() => handle(req, res))
      .catch((error) => {
        if (res.headersSent) { try { res.destroy(); } catch { /* ignore */ } return; }
        fail(res, error);
      });
  });

  async function listen(port = 0, host = '127.0.0.1') {
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      server.once('error', onError);
      server.listen(port, host, () => { server.removeListener('error', onError); resolve(); });
    });
    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;
    return {
      port: actualPort,
      host,
      url: `http://${host}:${actualPort}`,
      close: () => new Promise((resolve) => server.close(() => resolve())),
    };
  }

  return { server, service, store, layout, listen, config: { maxUploadBytes } };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    const port = Number.parseInt(process.env.PORT || '8787', 10);
    const host = process.env.HOST || '127.0.0.1';
    const tokenSecret = process.env.FILE_LINK_TOKEN_SECRET || '';
    if (tokenSecret.length < 16) throw new Error('FILE_LINK_TOKEN_SECRET (>=16 chars) is required');
    const dataDir = process.env.FILE_LINK_DATA_DIR || path.join(ROOT_DIR, 'runtime', 'data');
    const indexedRoot = process.env.FILE_LINK_INDEXED_ROOT || path.join(ROOT_DIR, 'runtime', 'indexed');
    fs.mkdirSync(indexedRoot, { recursive: true });
    const maxUploadBytes = (Number(process.env.FILE_LINK_MAX_UPLOAD_MB) || 32) * 1024 * 1024;
    const app = createFileLinkServer({ dataDir, indexedRoot, tokenSecret, maxUploadBytes });
    const info = await app.listen(port, host);
    console.log(`aike-file-link v${APP_VERSION} listening on ${info.url}`);
    const shutdown = async () => { await info.close(); process.exit(0); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error(`aike-file-link: ${error?.message || error}`);
    process.exit(1);
  }
}
