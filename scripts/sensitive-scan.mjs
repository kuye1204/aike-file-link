#!/usr/bin/env node
// Scan repository text files for absolute paths, secret material and optional team-specific rules.
// Built-in rules cover generic secrets/paths; organization-specific identifiers are supplied through
// an external private rules JSON (never stored in this repository) via --rules <file> or the
// FILE_LINK_SENSITIVE_RULES environment variable.
//
// External rules format:
//   { "rules": [ { "id": "team-marker", "pattern": "EXAMPLE_[0-9]+", "flags": "i" } ] }
// or: [ { "id": "...", "pattern": "...", "flags": "" } ]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKIP_DIRS = new Set(['.git', 'node_modules', 'runtime', '.demo-runtime', 'coverage']);
const BUILTIN_RULES = [
  { id: 'windows-absolute-path', regex: /\b[A-Za-z]:\\[^\s"'`]+/ },
  { id: 'database-connection-string', regex: /jdbc:(mysql|postgresql|mariadb):/i },
  { id: 'private-key', regex: /BEGIN (RSA |OPENSSH |EC |DSA )?PRIVATE KEY/ },
  { id: 'secret-material', regex: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}/ },
];

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function parseExternalRules(filePath) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read external rules file: ${error.message}`);
  }
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.rules) ? raw.rules : null;
  if (!list) throw new Error('external rules must be an array or an object with a rules array');
  const parsed = [];
  for (const [index, rule] of list.entries()) {
    const id = String(rule?.id || '').trim();
    const pattern = String(rule?.pattern || '');
    const flags = String(rule?.flags || '');
    if (!id || !pattern) throw new Error(`invalid rule at index ${index}: id and pattern are required`);
    let regex;
    try { regex = new RegExp(pattern, flags); } catch (error) { throw new Error(`invalid regex for rule ${id}: ${error.message}`); }
    parsed.push({ id, regex });
  }
  return parsed;
}

const rootDir = path.resolve(arg('--root', path.join(SCRIPT_DIR, '..')));
const rulesPathRaw = arg('--rules', process.env.FILE_LINK_SENSITIVE_RULES || '');
let externalRules = [];
if (rulesPathRaw) {
  try {
    externalRules = parseExternalRules(path.resolve(rulesPathRaw));
  } catch (error) {
    console.error(`SENSITIVE SCAN CONFIG ERROR: ${error.message}`);
    process.exit(2);
  }
}
const RULES = [...BUILTIN_RULES, ...externalRules];
const findings = [];
let scanned = 0;

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    let buffer;
    try { buffer = fs.readFileSync(full); } catch { continue; }
    const text = buffer.toString('utf8');
    scanned += 1;
    const relative = path.relative(rootDir, full).split(path.sep).join('/') || path.basename(full);
    for (const rule of RULES) {
      rule.regex.lastIndex = 0;
      const match = rule.regex.exec(text);
      if (match) {
        const line = text.slice(0, match.index).split(/\r?\n/).length;
        findings.push(`${relative}:${line} [${rule.id}]`);
      }
    }
  }
}

if (!fs.existsSync(rootDir)) {
  console.error(`SENSITIVE SCAN CONFIG ERROR: root directory does not exist: ${rootDir}`);
  process.exit(2);
}
walk(rootDir);

if (findings.length) {
  console.error(`SENSITIVE SCAN FAIL: ${findings.length} finding(s) across ${scanned} files (externalRules=${externalRules.length})`);
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}
console.log(`SENSITIVE SCAN PASS: 0 findings across ${scanned} files (externalRules=${externalRules.length})`);
process.exit(0);
