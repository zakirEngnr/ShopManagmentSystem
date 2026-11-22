# Test Baseline

Recorded: 2026-11-17 (Asia/Karachi)
Branch: `fix/concurrency-idempotency-integrity` @ `ea4b579aec2d9ee382e2561aaea16d224b6a2981`

## Environment

| Item | Value |
|---|---|
| OS | Ubuntu 26.04.1 LTS |
| Node.js | **v25.2.1 (non-LTS)** |
| pnpm | 12.18.0 |
| Prisma | 7.10.1 |
| Workspace root | `cosmetic-shop/` |
| Lockfile | `cosmetic-shop/pnpm-lock.yaml` (`2f14df67…0de9f8`, unchanged) |

Node v25.2.1 is not an LTS release. Prisma prints a support warning on this
version ("Prisma only supports Node.js versions 20.19+, 22.12+, 24.0+"). Any
native-module failure on Node 25 is classified **class A**; dependency versions
were not changed to work around it.

## Isolation

The suites were intentionally **not** run in the repository working tree. They
ran in a throw-away copy so that the development database and its protected
neighbours could never be touched:

**Important:** the sandbox copy must be located **outside** the OS temp
directory (e.g. `/home/.../sandbox` or `/opt/...`), never under `/tmp`. The
`db-reconcile` test `the CLI refuses --apply on a path outside the disposable
roots` treats the entire OS temp directory as a disposable root, so a sandbox
placed under `/tmp` causes that test to fail (the test path is considered
disposable). Expected backend result when run at a non-`/tmp` location: all
tests pass when the sandbox is outside the OS temp directory.

```
/tmp/opencode/sandbox/        # copy of cosmetic-shop/ including uncommitted work
```

Excluded from the copy: `node_modules/`, `.env`, `shop.db*`, `backups/`,
`recovery-snapshots/`, `uploads/`. Verified afterwards: no `shop.db*` anywhere
in the sandbox, no `.env`, no protected directories, and **no symlinks at all**
(so nothing can resolve back into the real repository).

Every command used temp-only database/backup/upload paths under
`/tmp/cosmetic-shop-backend-tests/sandbox-baseline/` and a throwaway
`JWT_SECRET` that was never printed. `BACKUP_COPY_DIR` was created before the
run (the cause of the earlier class-A backup-concurrency failure).

## Commands and results

| Step | Command (cwd) | Result |
|---|---|---|
| Install | `pnpm install --frozen-lockfile` (`/tmp/opencode/sandbox`) | **exit 0**, 304 packages, 251 ms, lockfile in sync |
| Prisma client | `pnpm --filter backend prisma:generate` | **exit 0**, 258 ms, v7.10.1 |
| Backend suite | `pnpm test` (`apps/backend`) | **exit 1** — 656 tests, **651 pass, 5 fail**, 0 skipped, 137 s |
| Frontend suite | `pnpm test` (`apps/frontend`) | **exit 0** — 316 tests, **316 pass, 0 fail**, 8.3 s |
| Lint | `pnpm --filter frontend lint` (oxlint) | **exit 0** — 63 warnings, **0 errors** |
| Build | `pnpm --filter frontend build` (vite) | **exit 0** — 2169 modules, `dist/assets/index-7Z6olTHE.js` 634.00 kB (gzip 165.69 kB), CSS 87.92 kB |

## Wipe tests: before and after the fix

`apps/backend/wipe-data.mjs` previously hardcoded `file:./shop.db`, ignored
`DATABASE_URL`, and had no confirmation, dry-run, protection or transaction.

| Run | `wipe:` tests | Side effects |
|---|---|---|
| Before the fix (real repo) | **7 of 7 failed** | one invocation deleted real `PurchaseItem` rows before aborting on `P2003`; partial deletion, no rollback |
| After the fix (sandbox) | **7 of 7 passed** | disposable temp DB only; single transaction; admin user preserved |

The earlier class-A backup-concurrency failure
(`two processes that back up at the same time…`) **passes** once
`BACKUP_COPY_DIR` exists.

## Backend failure classification (5 failures, all class A)

All five also **passed** in the earlier real-repo run; each one depends on a
file that the isolation rules deliberately exclude, or on the copy not living
under `/tmp`.

| Test | Root cause | Class |
|---|---|---|
| `a relative DATABASE_URL always resolves against the backend root` | asserts the resolved path is not under `os.tmpdir()`; the sandbox itself is under `/tmp` | A (sandbox location) |
| `the CLI refuses --apply on a path outside the disposable roots` | the CLI's disposable root is the OS temp dir; the sandbox is under `/tmp`, so an in-repo path is considered disposable | A (sandbox location) |
| `rejects a symlink inside the test directory that points at shop.db` | symlink target `shop.db` does not exist in the sandbox, so the guard cannot resolve it | A (shop.db excluded) |
| `F-10: the real .env secret is not exposed by the validation` | reads `apps/backend/.env`, which is deliberately excluded | A (.env excluded) |
| `a valid backup restores the database and every aggregate` | scans `apps/backend/backups/`, which is deliberately excluded | A (backups excluded) |

No class-B (pre-existing repository) failures remain.

## Notes

- Do **not** fix the five class-A failures by copying `.env`, `shop.db` or
  `backups/` into the sandbox; the correct fix is to run those five tests in an
  environment that has the protected files, or to make them skip when the
  protected inputs are absent.
- `pnpm ignored-builds` on pnpm 12.18.0 always reports
  "Cannot identify as no node_modules found" (reproduced in an empty scratch
  project). This is a command-level limitation, not a repository defect; build
  approvals were verified from install output (`pendingBuilds: []`).
- The real `shop.db` was not opened, migrated, seeded or modified during this
  baseline run and remains at size 290816, mtime
  `2026-11-17 07:47:50.768543784 +0500` (the frozen post-incident value).
