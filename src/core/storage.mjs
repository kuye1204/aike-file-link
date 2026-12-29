import fs from 'node:fs';
import path from 'node:path';
import { FileLinkError } from './errors.mjs';
import { isInside, normalizeRelPath } from './util.mjs';

export function createLayout({ dataDir, indexedRoot }) {
  if (!dataDir) throw new Error('dataDir is required');
  if (!indexedRoot) throw new Error('indexedRoot is required');
  const data = path.resolve(dataDir);
  const indexed = path.resolve(indexedRoot);
  const managed = path.join(data, 'managed');
  const layout = {
    dataDir: data,
    indexedRoot: indexed,
    managedRoot: managed,
    importsDir: path.join(managed, 'imports'),
    trashDir: path.join(managed, 'trash'),
    dbFile: path.join(data, 'store.json'),
  };
  fs.mkdirSync(layout.dataDir, { recursive: true });
  fs.mkdirSync(layout.importsDir, { recursive: true });
  fs.mkdirSync(layout.trashDir, { recursive: true });
  return layout;
}

function assertRealPathInside(rootDir, fullPath, code = 'path_escape') {
  let realRoot;
  let realFull;
  try {
    realRoot = fs.realpathSync(rootDir);
    realFull = fs.realpathSync(fullPath);
  } catch {
    throw new FileLinkError(404, 'file_missing', 'File is missing');
  }
  if (!isInside(realRoot, realFull)) throw new FileLinkError(400, code, 'Resolved path escapes its allowed root');
  return realFull;
}

/** Resolve a relative path inside the read-only indexed root without touching the filesystem. */
export function resolveIndexedPath(indexedRoot, relativePath) {
  const rel = normalizeRelPath(relativePath);
  const root = path.resolve(indexedRoot);
  const full = path.resolve(root, ...rel.split('/'));
  if (!isInside(root, full)) throw new FileLinkError(400, 'invalid_path', 'Path escapes the indexed root');
  return { relativePath: rel, fullPath: full };
}

/** Return the real path of an existing indexed file, rejecting symlink escapes. */
export function resolveExistingIndexedFile(indexedRoot, relativePath) {
  const resolved = resolveIndexedPath(indexedRoot, relativePath);
  const real = assertRealPathInside(indexedRoot, resolved.fullPath, 'indexed_path_escape');
  let stat;
  try { stat = fs.statSync(real); } catch { throw new FileLinkError(404, 'file_missing', 'File is missing'); }
  if (!stat.isFile()) throw new FileLinkError(400, 'not_a_file', 'Indexed path is not a regular file');
  return { relativePath: resolved.relativePath, fullPath: real, stat };
}

export function resolveManagedFilePath(layout, storedPath, { mustExist = true } = {}) {
  const rel = normalizeRelPath(storedPath);
  const root = path.resolve(layout.importsDir);
  const full = path.resolve(root, ...rel.split('/'));
  if (!isInside(root, full)) throw new FileLinkError(400, 'invalid_managed_path', 'Managed path escapes imports directory');
  if (!mustExist) return { relativePath: rel, fullPath: full };
  const real = assertRealPathInside(layout.importsDir, full, 'managed_path_escape');
  let stat;
  try { stat = fs.statSync(real); } catch { throw new FileLinkError(404, 'file_missing', 'Managed file is missing'); }
  if (!stat.isFile()) throw new FileLinkError(400, 'not_a_file', 'Managed path is not a regular file');
  return { relativePath: rel, fullPath: real, stat };
}

export function resolveQuarantineFilePath(layout, quarantinePath, { mustExist = true } = {}) {
  const rel = normalizeRelPath(quarantinePath);
  if (!rel.startsWith('trash/')) throw new FileLinkError(400, 'invalid_quarantine_path', 'Quarantine path must live under trash/');
  const root = path.resolve(layout.managedRoot);
  const full = path.resolve(root, ...rel.split('/'));
  if (!isInside(layout.trashDir, full)) throw new FileLinkError(400, 'invalid_quarantine_path', 'Quarantine path escapes trash directory');
  if (!mustExist) return { relativePath: rel, fullPath: full };
  const real = assertRealPathInside(layout.trashDir, full, 'quarantine_path_escape');
  let stat;
  try { stat = fs.statSync(real); } catch { throw new FileLinkError(404, 'quarantine_file_missing', 'Quarantine copy is missing'); }
  if (!stat.isFile()) throw new FileLinkError(400, 'not_a_file', 'Quarantine path is not a regular file');
  return { relativePath: rel, fullPath: real, stat };
}

export function moveFileSafe(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.renameSync(source, destination);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    fs.copyFileSync(source, destination);
    fs.unlinkSync(source);
  }
}

export function removeFileQuietly(filePath) {
  try { fs.unlinkSync(filePath); } catch { /* ignore cleanup failure */ }
}
