#!/usr/bin/env node
// money-profiler CLI — READ-ONLY profiling of a disposable copy of the shop DB.
//
// Requires Node >= 22.5 (node:sqlite) — the repo `.nvmrc` is 22.
//
// Usage:
//   node scripts/money-profiler/profile.mjs \
//     --db /tmp/copy.db --disposable-root /tmp --yes-disposable \
//     [--json report.json] [--summary summary.txt] [--allow-in-repo] \
//     [--max-paisa 1000000000000000]
//
// Exit codes: 0 = CLEAN, 3 = QUARANTINED, 2 = refused / usage / error.
import fs from 'node:fs';
import { assertSafeTarget, openReadOnly, SafetyError } from './lib/safety.mjs';
import { profileDatabase } from './lib/profile.mjs';
import { PROVISIONAL_MAX_MONEY_PAISA, MONETARY_COLUMNS } from './lib/policy.mjs';

function parseArgs(argv) {
  const out = { db: null, disposableRoot: null, yesDisposable: false, allowInRepo: false, json: null, summary: null, maxPaisa: PROVISIONAL_MAX_MONEY_PAISA, livePath: undefined, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => { i += 1; if (i >= argv.length) throw new Error(`missing value for ${a}`); return argv[i]; };
    if (a === '--db') out.db = next();
    else if (a === '--disposable-root') out.disposableRoot = next();
    else if (a === '--yes-disposable') out.yesDisposable = true;
    else if (a === '--allow-in-repo') out.allowInRepo = true;
    else if (a === '--json') out.json = next();
    else if (a === '--summary') out.summary = next();
    else if (a === '--live-path') out.livePath = next();
    else if (a === '--max-paisa') out.maxPaisa = BigInt(next());
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function pad(s, n) { return String(s).padEnd(n); }

function renderSummary(report) {
  const lines = [];
  lines.push('money-profiler — READ-ONLY financial data profile');
  lines.push(`generated: ${report.generatedAt}   node: ${report.nodeVersion}   sqlite: ${report.sqliteVersion}`);
  lines.push(`database: ${report.database.path}`);
  lines.push(`sha256:   ${report.database.sha256}   size: ${report.database.size}   mtime: ${report.database.mtime}`);
  lines.push(`journal:  ${report.database.journalMode}   integrity: ${report.database.integrityCheck.join(',')}   fk violations: ${report.database.foreignKeyViolationCount}`);
  lines.push(`policy:   ${report.policy.id} (PROVISIONAL=${report.policy.provisional})  maxPaisa=${report.policy.maxMoneyPaisa}`);
  lines.push(`columns:  ${report.monetaryColumnCount}`);
  lines.push(`overall:  ${report.summary.overall}   clean=${report.summary.cleanColumns} quarantined=${report.summary.quarantinedColumnCount}`);
  if (report.database.warnings.length) lines.push(`warnings: ${report.database.warnings.join(' | ')}`);
  lines.push('');
  lines.push(`${pad('STATUS', 12)} ${pad('COLUMN', 42)} ${pad('rows', 6)} ${pad('null', 5)} ${pad('zero', 5)} ${pad('neg', 4)} ${pad('min', 14)} ${pad('max', 14)}`);
  for (const c of report.columns) {
    lines.push(`${pad(c.status, 12)} ${pad(`${c.table}.${c.column}`, 42)} ${pad(c.rows, 6)} ${pad(c.nulls, 5)} ${pad(c.zeros, 5)} ${pad(c.negatives, 4)} ${pad(c.minRupees ?? '-', 14)} ${pad(c.maxRupees ?? '-', 14)}`);
  }
  lines.push('');
  lines.push('invariants:');
  for (const inv of report.invariants) lines.push(`  ${pad(inv.status, 9)} ${inv.name}${inv.detail ? '  (' + inv.detail + ')' : ''}${inv.status === 'MISMATCH' ? `  mismatchedRows=${inv.mismatchedRows}` : ''}`);
  lines.push('');
  lines.push('schema notes:');
  lines.push(`  appliedMigrations=${report.schemaNotes.appliedMigrations}`);
  lines.push(`  khataCustomerCascade=${report.schemaNotes.flags.khataCustomerCascade} expenseHistoryCascade=${report.schemaNotes.flags.expenseHistoryCascade}`);
  if (report.summary.quarantinedColumns.length) lines.push(`  quarantined: ${report.summary.quarantinedColumns.join(', ')}`);
  return lines.join('\n') + '\n';
}

function fail(err) {
  const code = err instanceof SafetyError ? err.code : 'ERROR';
  const payload = { tool: 'money-profiler', ok: false, code, error: err.message };
  process.stderr.write(JSON.stringify(payload) + '\n');
  return 2;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (err) { return fail(err); }
  if (args.help) {
    process.stdout.write('usage: node profile.mjs --db <copy.db> --disposable-root <dir> --yes-disposable [--json out] [--summary out]\n');
    return 0;
  }

  let target;
  try {
    target = assertSafeTarget(args.db, {
      disposableRoot: args.disposableRoot,
      yesDisposable: args.yesDisposable,
      allowInRepo: args.allowInRepo,
      livePath: args.livePath,
    });
  } catch (err) { return fail(err); }

  let db;
  try { db = openReadOnly(target.realpath); }
  catch (err) { return fail(err); }

  let report;
  try {
    report = profileDatabase(db, { target, maxPaisa: args.maxPaisa });
  } catch (err) { return fail(err); }
  finally { try { db.close(); } catch { /* ignore */ } }

  // The tool must inventory exactly the 25 known columns.
  if (report.monetaryColumnCount !== MONETARY_COLUMNS.length) {
    report.database.warnings.push(`inventory mismatch: profiled ${report.monetaryColumnCount} columns`);
  }

  const summary = renderSummary(report);
  if (args.json) fs.writeFileSync(args.json, JSON.stringify(report, null, 2) + '\n');
  if (args.summary) fs.writeFileSync(args.summary, summary);
  process.stdout.write(summary);
  return report.summary.overall === 'CLEAN' ? 0 : 3;
}

process.exitCode = main();