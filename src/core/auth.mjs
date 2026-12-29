import crypto from 'node:crypto';
import { FileLinkError } from './errors.mjs';

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

function parseB64url(text) {
  return Buffer.from(text, 'base64url');
}

function requireSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error('token secret must be at least 16 characters');
  }
  return secret;
}

/**
 * Issue a compact HS256 JWT-like bearer token using only Node.js built-ins.
 * Claims: sub (principal id), name, roles (string array), iat, exp.
 */
export function signToken({ secret, sub, name = '', roles = [], ttlSeconds = 3600, nowSeconds = Math.floor(Date.now() / 1000) }) {
  requireSecret(secret);
  if (!sub || typeof sub !== 'string') throw new Error('sub is required');
  const cleanRoles = [...new Set((Array.isArray(roles) ? roles : []).map((r) => String(r).trim()).filter(Boolean))];
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({ sub, name: String(name || ''), roles: cleanRoles, iat: nowSeconds, exp: nowSeconds + Math.max(1, Number(ttlSeconds) || 3600) }));
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function verifyToken(token, secret, { nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  requireSecret(secret);
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new FileLinkError(401, 'token_invalid', 'Malformed bearer token');
  const [headerText, payloadText, signatureText] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(parseB64url(headerText).toString('utf8'));
    payload = JSON.parse(parseB64url(payloadText).toString('utf8'));
  } catch {
    throw new FileLinkError(401, 'token_invalid', 'Malformed bearer token');
  }
  if (header?.alg !== 'HS256') throw new FileLinkError(401, 'token_invalid', 'Unsupported token algorithm');
  const expected = crypto.createHmac('sha256', secret).update(`${headerText}.${payloadText}`).digest();
  const actual = parseB64url(signatureText);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new FileLinkError(401, 'token_invalid', 'Invalid token signature');
  }
  if (!payload || typeof payload.sub !== 'string' || !payload.sub) throw new FileLinkError(401, 'token_invalid', 'Token subject missing');
  if (!Number.isFinite(payload.exp) || payload.exp <= nowSeconds) throw new FileLinkError(401, 'token_expired', 'Token has expired');
  const roles = Array.isArray(payload.roles) ? payload.roles.map(String) : [];
  return {
    id: payload.sub,
    name: String(payload.name || ''),
    roles,
    isAdmin: roles.includes('admin'),
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
}

export function bearerFromAuthorizationHeader(value) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(value || '').trim());
  return match ? match[1] : '';
}
