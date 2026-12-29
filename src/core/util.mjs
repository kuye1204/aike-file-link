import path from 'node:path';
import crypto from 'node:crypto';
import { FileLinkError } from './errors.mjs';

export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.svg', '.tif', '.tiff']);
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function cleanText(value, max = 200) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
}

export function randomId() {
  return crypto.randomUUID();
}

export function sha256Hex(data) {
  const hash = crypto.createHash('sha256');
  hash.update(typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
  return hash.digest('hex');
}

export function extOf(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  return ext.length > 32 ? ext.slice(0, 32) : ext;
}

export function mediaKindForFileName(fileName) {
  return IMAGE_EXTENSIONS.has(extOf(fileName)) ? 'IMAGE' : 'FILE';
}

export function isImageExt(ext) {
  return IMAGE_EXTENSIONS.has(String(ext || '').toLowerCase());
}

/** Normalize a relative path using forward slashes; reject absolute paths, drive letters, NUL and traversal. */
export function normalizeRelPath(input) {
  if (typeof input !== 'string' || !input.trim()) throw new FileLinkError(400, 'invalid_path', 'A non-empty relative path is required');
  if (input.includes('\0')) throw new FileLinkError(400, 'invalid_path', 'Path contains a NUL byte');
  let text = input.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(text) || text.startsWith('/')) throw new FileLinkError(400, 'invalid_path', 'Absolute paths are not allowed');
  const parts = text.split('/').filter((part) => part.length > 0);
  if (!parts.length) throw new FileLinkError(400, 'invalid_path', 'Path is empty');
  for (const part of parts) {
    if (part === '.' || part === '..' || part.includes(':')) throw new FileLinkError(400, 'invalid_path', 'Path traversal is not allowed');
  }
  return parts.join('/');
}

/** Make a single safe path/file segment (no separators, control characters or reserved device names). */
export function safeSegment(value, max = 160) {
  let text = String(value ?? '').trim().replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').replace(/[. ]+$/g, '').slice(0, max);
  if (!text || text === '.' || text === '..') return '';
  if (WINDOWS_RESERVED.test(text)) text = `_${text}`;
  return text;
}

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function normalizeSha256(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(text) ? text : null;
}
