import fs from 'node:fs';
import path from 'node:path';
import { extOf, mediaKindForFileName, sha256Hex } from './util.mjs';

function deterministicInt(seed, tag, mod) {
  const hex = sha256Hex(`${seed}:${tag}`).slice(0, 12);
  return parseInt(hex, 16) % mod;
}

function asciiStl(tag, seed) {
  const dx = 0.05 + deterministicInt(seed, `${tag}:x`, 40) / 100;
  const dy = 0.05 + deterministicInt(seed, `${tag}:y`, 40) / 100;
  const dz = 0.05 + deterministicInt(seed, `${tag}:z`, 40) / 100;
  const verts = [[0, 0, 0], [10 + dx, 0, 0], [0, 10 + dy, 0], [0, 0, 10 + dz]];
  const faces = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
  let text = `solid ${tag}\n`;
  for (const face of faces) {
    text += ' facet normal 0 0 1\n  outer loop\n';
    for (const index of face) text += `   vertex ${verts[index][0]} ${verts[index][1]} ${verts[index][2]}\n`;
    text += '  endloop\n endfacet\n';
  }
  return `${text}endsolid ${tag}\n`;
}

function syntheticStep(tag, seed) {
  return [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('Synthetic demo placeholder for ${tag}; not a validated CAD model'),'2;1');`,
    `FILE_NAME('${tag}.step','2026-01-01T00:00:00',('aike-file-link synthetic generator'),('demo'),'','','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
    `/* deterministic demo marker ${deterministicInt(seed, `${tag}:step`, 100000)} */`,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

function syntheticSvg(tag, colorIndex) {
  const palette = ['#0f766e', '#2563eb', '#b45309', '#7c3aed'];
  const color = palette[colorIndex % palette.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">\n  <rect width="320" height="200" fill="#0f172a"/>\n  <rect x="60" y="45" width="200" height="110" rx="18" fill="${color}"/>\n  <circle cx="160" cy="100" r="32" fill="#f8fafc" fill-opacity="0.85"/>\n  <text x="160" y="184" fill="#e2e8f0" font-family="sans-serif" font-size="14" text-anchor="middle">${tag}</text>\n</svg>\n`;
}

function syntheticPdf(tag) {
  return `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]>>endobj\n% synthetic demo placeholder: ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF\n`;
}

/**
 * Generate a deterministic, synthetic demo workspace (ASCII STL, placeholder STEP/PRT/PDF, SVG screenshots).
 * No real engineering data is used or required.
 */
export function generateSyntheticWorkspace(rootDir, { parts = 6, prefix = 'DEMO', seed = 'aike-file-link-demo', manifestFile = null, projects = null } = {}) {
  if (!rootDir) throw new Error('rootDir is required');
  const count = Math.max(1, Math.min(200, Number(parts) || 6));
  const root = path.resolve(rootDir);
  const labels = [prefix, ...(projects || [])];
  if (!labels.every(x => typeof x === 'string' && /^[a-z0-9_-]+$/i.test(x)))
    throw new Error('Use letters, digits, underscores or hyphens for project names and prefix');
  if (manifestFile && fs.existsSync(manifestFile)) throw new Error('Manifest already exists');
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink() || fs.readdirSync(root).length)
    throw new Error('Use an empty, non-symlink output directory');
  const projectNames = Array.isArray(projects) && projects.length ? projects : ['project-alpha', 'project-beta'];
  const files = [];
  const write = (relativePath, content) => {
    const full = path.join(root, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    fs.writeFileSync(full, buffer, { flag: 'wx' });
    files.push({ relativePath, sizeBytes: buffer.length, sha256: sha256Hex(buffer), mediaKind: mediaKindForFileName(relativePath) });
  };
  for (let i = 1; i <= count; i += 1) {
    const project = projectNames[(i - 1) % projectNames.length];
    const code = `${prefix}-P${String(i).padStart(3, '0')}`;
    const label = `demo-part-${String(i).padStart(2, '0')}`;
    write(`${project}/${code}_${label}_V1.0.stl`, asciiStl(code, seed));
    if (i <= 2) {
      write(`${project}/${code}_${label}_V1.0.step`, syntheticStep(`${code}; ${deterministicInt(seed, `${code}:sn`, 99999)}`, seed));
      write(`${project}/${code}_${label}_front.svg`, syntheticSvg(`${code} front`, i));
    }
    if (i === 3) {
      write(`${project}/${code}_${label}_archive.prt`, `Synthetic demo PRT placeholder (${code}); archive only, not previewable\n`);
      write(`${project}/${code}_${label}_notes.pdf`, syntheticPdf(code));
    }
  }
  write('unlinked/same-name-demo.stl', asciiStl('UNLINKED-SAME-NAME', seed));
  write('unlinked/readme.txt', 'Synthetic unlinked demo file. Default access policy denies it without an explicit permission.\n');
  const manifest = {
    schema: 'aike-file-link-demo/v1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    deterministicSeed: seed,
    rootName: path.basename(root),
    files,
  };
  if (manifestFile) {
    fs.mkdirSync(path.dirname(path.resolve(manifestFile)), { recursive: true });
    fs.writeFileSync(path.resolve(manifestFile), JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  }
  return manifest;
}

export function summarizeManifest(manifest) {
  const byExt = {};
  for (const file of manifest.files || []) {
    const ext = extOf(file.relativePath) || '(none)';
    byExt[ext] = (byExt[ext] || 0) + 1;
  }
  return { files: manifest.files?.length || 0, byExt };
}
