import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// scripts/lib/maintenance-safety.mjs -> scripts/lib -> scripts -> apps/backend
export const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BACKEND_ROOT = path.resolve(SCRIPTS_DIR, '..');

const PROTECTED_BASENAMES = [/^shop\.db$/i, /^shop\.db\..*$/i];

export function isProtectedPath(target) {
  const resolved = path.resolve(target);
  const base = path.basename(resolved);
  if (PROTECTED_BASENAMES.some((re) => re.test(base))) {
    return { protected: true, reason: `file name "${base}" matches the protected shop.db / shop.db backup pattern` };
  }
  const backupsDir = path.join(BACKEND_ROOT, 'backups');
  if (resolved === backupsDir || resolved.startsWith(backupsDir + path.sep)) {
    return { protected: true, reason: `path is inside the protected backups directory (${backupsDir})` };
  }
  return { protected: false, reason: null };
}

export function loadEnv() {
  const envPath = path.join(BACKEND_ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

export function resolveTargetPath(dbArg) {
  const raw = (dbArg && String(dbArg).trim()) || (process.env.DATABASE_URL && String(process.env.DATABASE_URL).trim());
  if (!raw) {
    throw new Error('DATABASE_URL is not set and --db was not provided.\nThis tool never selects a database automatically.');
  }
  let rest = raw;
  if (rest.startsWith('file:')) {
    rest = rest.slice('file:'.length);
    if (rest.startsWith('//')) rest = rest.slice(2);
  }
  try { rest = decodeURIComponent(rest); } catch {}
  const resolved = path.isAbsolute(rest) ? path.normalize(rest) : path.resolve(BACKEND_ROOT, rest);
  return resolved;
}

export function assertSafeTarget(targetPath, options = {}) {
  const allowProduction = options.allowProduction === true;
  const allowRealShop = options.allowRealShop === true;
  const nodeEnv = options.nodeEnv || process.env.NODE_ENV || 'development';

  if (!allowProduction && nodeEnv === 'production') {
    throw new Error('refusing to run while NODE_ENV=production.\nPass --allow-production to override.');
  }

  const check = isProtectedPath(targetPath);
  if (check.protected && !allowRealShop) {
    throw new Error(`refusing to touch protected database: ${targetPath} (${check.reason}).\nPass --allow-real-shop to override.`);
  }
  // backups dir is never allowed, even with override
  const backupsDir = path.join(BACKEND_ROOT, 'backups');
  const resolved = path.resolve(targetPath);
  if (resolved === backupsDir || resolved.startsWith(backupsDir + path.sep)) {
    throw new Error(`refusing to touch protected backups directory: ${targetPath}.`);
  }
}

export function parseCommonArgs(argv) {
  const opts = {
    db: null,
    confirm: null,
    yes: false,
    force: false,
    iUnderstand: false,
    dryRun: false,
    allowProduction: false,
    allowRealShop: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${arg}`);
      return v;
    };
    if (arg === '--db') opts.db = next();
    else if (arg.startsWith('--db=')) opts.db = arg.slice('--db='.length);
    else if (arg === '--confirm') opts.confirm = next();
    else if (arg.startsWith('--confirm=')) opts.confirm = arg.slice('--confirm='.length);
    else if (arg === '--yes' || arg === '-y') opts.yes = true;
    else if (arg === '--force') opts.force = true;
    else if (arg === '--i-understand' || arg === '--i-know-what-i-am-doing') opts.iUnderstand = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--allow-production') opts.allowProduction = true;
    else if (arg === '--allow-real-shop') opts.allowRealShop = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

export function hasConfirmation(opts, acceptedTokens) {
  if (opts.yes || opts.force || opts.iUnderstand) return true;
  if (opts.confirm == null) return false;
  const token = String(opts.confirm).trim().toUpperCase();
  return acceptedTokens.includes(token);
}
