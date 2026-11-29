// Path safety + strict read-only opening.
//
// A filename check alone is not enough: a symlink, a hardlink, a renamed copy
// in a protected directory, or a path that resolves onto the live database all
// have to be refused. This module resolves real paths, compares device/inode
// identity with the live database, enforces an explicit disposable root,
// requires explicit confirmation, and refuses the application's protected
// directories.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));

/** apps/backend */
export const BACKEND_ROOT = path.resolve(HERE, '..', '..', '..');
/** The live database and every derived file. */
export const PROTECTED_DB_NAME = /^shop\.db([.-].*)?$/i;
/** Directories next to the live database that must never be profiled. */
export const PROTECTED_DIRS = ['backups', 'recovery-snapshots'].map((d) => path.join(BACKEND_ROOT, d));

export class SafetyError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'SafetyError';
    this.code = code;
    this.details = details;
  }
}

/** Resolve a DATABASE_URL to an absolute file path (same rules as the app). */
export function resolveDatabaseUrlToPath(url, baseDir = BACKEND_ROOT) {
  const raw = String(url ?? '').trim();
  if (!raw.startsWith('file:')) return null;
  let rest = raw.slice('file:'.length);
  if (rest.startsWith('//')) rest = rest.slice(2);
  let decoded = rest;
  try { decoded = decodeURIComponent(rest); } catch { decoded = rest; }
  if (!decoded) return null;
  return path.isAbsolute(decoded) ? path.normalize(decoded) : path.resolve(baseDir, decoded);
}

/** The path of the live database (env DATABASE_URL or the default shop.db). */
export function liveDatabasePath(env = process.env, baseDir = BACKEND_ROOT) {
  const fromEnv = resolveDatabaseUrlToPath(env.DATABASE_URL, baseDir);
  return fromEnv ?? path.join(baseDir, 'shop.db');
}

function realpathOrNull(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

function statOrNull(p) {
  try { return fs.statSync(p); } catch { return null; }
}

/** Streaming SHA-256 of a file (read-only). */
export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function isInside(child, parent) {
  const c = child.endsWith(path.sep) ? child.slice(0, -1) : child;
  const p = parent.endsWith(path.sep) ? parent.slice(0, -1) : parent;
  return c === p || c.startsWith(p + path.sep);
}

/**
 * Validate that `targetPath` is a disposable COPY that is safe to open read-only.
 * Throws SafetyError on any unsafe condition.
 *
 * @param {string} targetPath - the explicitly supplied database path.
 * @param {object} opts
 * @param {string} opts.disposableRoot - required; the copy must live under it.
 * @param {boolean} opts.yesDisposable - required confirmation.
 * @param {boolean} [opts.allowInRepo]
 * @param {string} [opts.livePath]
 * @returns {object} resolved target facts.
 */
export function assertSafeTarget(targetPath, opts) {
  const warnings = [];
  if (typeof targetPath !== 'string' || targetPath.trim() === '') {
    throw new SafetyError('NO_TARGET', 'no --db target was supplied');
  }
  if (typeof opts?.disposableRoot !== 'string' || opts.disposableRoot.trim() === '') {
    throw new SafetyError('NO_DISPOSABLE_ROOT', '--disposable-root <dir> is required');
  }
  if (opts.yesDisposable !== true) {
    throw new SafetyError('NOT_CONFIRMED', '--yes-disposable is required (explicit confirmation this is a throw-away copy)');
  }

  const given = path.resolve(targetPath);
  const real = realpathOrNull(given);
  if (real === null) throw new SafetyError('NOT_FOUND', `target does not exist: ${given}`);

  const st = statOrNull(real);
  if (st === null || !st.isFile()) throw new SafetyError('NOT_A_FILE', `target is not a regular file: ${real}`);
  if (st.size === 0) throw new SafetyError('EMPTY', `target is empty: ${real}`);

  const base = path.basename(real);
  if (PROTECTED_DB_NAME.test(base)) {
    throw new SafetyError('PROTECTED_NAME', `refusing: basename "${base}" is the live database or one of its derived files`);
  }
  for (const dir of PROTECTED_DIRS) {
    if (isInside(real, dir)) throw new SafetyError('PROTECTED_DIR', `refusing: target is inside protected directory ${dir}`);
  }

  const rootReal = realpathOrNull(path.resolve(opts.disposableRoot));
  if (rootReal === null) throw new SafetyError('ROOT_NOT_FOUND', `disposable root does not exist: ${opts.disposableRoot}`);
  if (!isInside(real, rootReal)) {
    throw new SafetyError('OUTSIDE_ROOT', `refusing: ${real} is not inside the disposable root ${rootReal}`);
  }

  const livePath = opts.livePath ?? liveDatabasePath();
  const liveReal = realpathOrNull(livePath);
  const liveStat = liveReal ? statOrNull(liveReal) : null;

  if (liveReal && real === liveReal) {
    throw new SafetyError('IS_LIVE_PATH', `refusing: target resolves to the live database (${liveReal})`);
  }
  if (liveStat && st.dev === liveStat.dev && st.ino === liveStat.ino) {
    throw new SafetyError('SAME_INODE', `refusing: target is the same file (device/inode) as the live database ${liveReal} (hardlink/alias)`);
  }
  if (isInside(real, BACKEND_ROOT) && opts.allowInRepo !== true) {
    throw new SafetyError('IN_REPO', `refusing: target is inside the application directory ${BACKEND_ROOT}; copy it outside or pass --allow-in-repo`);
  }

  const sha256 = sha256File(real);
  if (liveStat) {
    try {
      const liveSha = sha256File(liveReal);
      if (liveSha === sha256) {
        warnings.push('target is byte-identical to the live database (a valid copy, but double-check you copied and did not point at it)');
      }
    } catch { /* live unreadable: ignore */ }
  }
  if (real !== given) warnings.push(`target path is a symlink/alias: ${given} -> ${real}`);
  for (const sidecar of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(real + sidecar)) warnings.push(`sidecar file present: ${path.basename(real + sidecar)}`);
  }

  return {
    given,
    realpath: real,
    size: st.size,
    mtime: st.mtime.toISOString(),
    mtimeMs: st.mtimeMs,
    dev: st.dev,
    ino: st.ino,
    sha256,
    livePath: liveReal,
    liveExists: liveReal !== null,
    warnings,
  };
}

/**
 * Open a database strictly read-only (FD-level `readOnly` + `query_only`).
 * Refuses to run when `node:sqlite` is unavailable (Node < 22.5).
 */
export function openReadOnly(filePath) {
  let sqlite;
  try { sqlite = require('node:sqlite'); } catch {
    throw new SafetyError('NO_NODE_SQLITE', 'node:sqlite is unavailable; this tool requires Node >= 22.5 (repo .nvmrc = 22)');
  }
  const db = new sqlite.DatabaseSync(filePath, { readOnly: true });
  db.exec('PRAGMA query_only=ON');
  return db;
}

export default {
  BACKEND_ROOT,
  PROTECTED_DB_NAME,
  PROTECTED_DIRS,
  SafetyError,
  resolveDatabaseUrlToPath,
  liveDatabasePath,
  sha256File,
  assertSafeTarget,
  openReadOnly,
};