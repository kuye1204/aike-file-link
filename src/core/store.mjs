import fs from 'node:fs';
import path from 'node:path';
import { randomId } from './util.mjs';

const SCHEMA = 'aike-file-link-store/v1';

function emptyState() {
  return {
    schema: SCHEMA,
    entities: [],
    assets: [],
    links: [],
    audits: [],
    grants: [],
  };
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    schema: SCHEMA,
    entities: Array.isArray(raw.entities) ? raw.entities : [],
    assets: Array.isArray(raw.assets) ? raw.assets : [],
    links: Array.isArray(raw.links) ? raw.links : [],
    audits: Array.isArray(raw.audits) ? raw.audits : [],
    grants: Array.isArray(raw.grants) ? raw.grants : [],
  };
}

/**
 * Small single-process JSON document store with atomic writes and draft/commit mutations.
 * For production workloads replace it with a transactional database behind the same service API.
 */
export class FileLinkStore {
  constructor({ dbFile, now = () => new Date().toISOString() }) {
    if (!dbFile) throw new Error('dbFile is required');
    this.dbFile = path.resolve(dbFile);
    this.now = now;
    fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
    this.db = this.load();
  }

  load() {
    try {
      return normalizeState(JSON.parse(fs.readFileSync(this.dbFile, 'utf8')));
    } catch {
      return emptyState();
    }
  }

  saveState(state) {
    const tmp = `${this.dbFile}.${process.pid}.${randomId()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, this.dbFile);
  }

  /** Run fn against a cloned draft; commit atomically only when fn returns without throwing. */
  mutate(fn) {
    const draft = structuredClone(this.db);
    const result = fn(draft);
    this.saveState(draft);
    this.db = draft;
    return result;
  }

  snapshot() {
    return structuredClone(this.db);
  }
}
