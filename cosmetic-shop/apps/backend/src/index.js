import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp, inspectFrontendBuild } from './app.js';
import { env } from './config/env.js';
import { logger } from './utils/logger.js';
import { isNodeVersionSupported, nodeVersionErrorMessage } from './utils/nodeVersion.js';
import { assertLocalDatabase, startBackupScheduler } from './services/backup.service.js';
import {
  checkDatabaseHealth,
  getDatabaseHealthSummary,
  reportDatabaseHealth,
} from './services/databaseHealth.service.js';

/**
 * Turn a server error into an actionable message for the shop owner.
 *
 * The most common one is the port that is already in use: the shop is
 * usually already running, and a raw stack trace tells the operator nothing.
 *
 * @param {Error} err - The error of the server.
 * @param {object} context
 * @param {number} context.port - The port that was configured.
 * @param {string} context.host - The host that was configured.
 * @returns {string} The message.
 */
export function describeServerError(err, { port, host } = {}) {
  if (err?.code === 'EADDRINUSE') {
    return `The port ${port} is already in use, so the shop was NOT started. `
      + 'The shop is probably already running - close the other copy of it (or the program that '
      + `uses port ${port}) and start it again.`;
  }

  return `The shop was NOT started: it could not listen on ${host}:${port}. `
    + `${err?.code ? `${err.code}: ` : ''}${err?.message ?? 'unknown error'}`;
}

/**
 * The checks that must pass before the shop starts serving.
 *
 * The order is the order of the startup sequence:
 *
 *   1. the environment is loaded and validated (src/config/env.js);
 *   2. the database path is resolved (src/utils/databasePath.js);
 *   3. the database file has to EXIST - a database that does not exist is
 *      never healthy, because every business query would fail with
 *      "no such table";
 *   4. the database has to be COMPATIBLE with this version of the
 *      application;
 *   5. the production build of the frontend has to exist when this process
 *      serves the shop interface.
 *
 * Nothing is created and no migration is applied here: a missing database is
 * reported with the instructions of the operator, who decides whether to
 * initialise a new shop or to restore a backup.
 *
 * @param {object} [options]
 * @param {object} [options.health] - The result of `checkDatabaseHealth()`.
 * @param {object} [options.build] - The result of `inspectFrontendBuild()`.
 * @returns {Promise<{ok: boolean, errors: string[], warnings: string[], health: object, build: object}>}
 */
export async function checkStartupReadiness(options = {}) {
  const health = options.health ?? (await checkDatabaseHealth());
  const build = options.build ?? inspectFrontendBuild();

  const errors = [];
  const warnings = [];

  if (!health.ok) {
    if (health.missing) {
      errors.push('The database of the shop is missing.');
      if (health.recovery?.message) errors.push(health.recovery.message);
    } else {
      errors.push('The database is not compatible with this version of the application.');
      // Include the specific reasons the health check found (missing
      // structure, an unsafe monetary state, or incomplete migration history)
      // so the operator sees WHY the shop refused to start.
      for (const detail of Array.isArray(health.errors) ? health.errors : []) {
        if (typeof detail === 'string' && detail.trim() !== '') errors.push(detail);
      }
      errors.push('Restore a compatible backup, or run the migrations.');
    }
  }

  if (!build.ok) {
    const message = `The frontend has not been built (${build.path}: ${build.reason}). `
      + 'Run: pnpm --filter frontend build';
    if (env.IS_PROD) {
      // This process serves the shop interface, so it cannot work without it.
      errors.push(message);
    } else {
      // In development the frontend is served separately by the Vite dev
      // server, so the build is only reported.
      warnings.push(message);
    }
  }

  return { ok: errors.length === 0, errors, warnings, health, build };
}

/**
 * Create the Express app and bind it to `host`:`port`.
 * Returns the http.Server so callers (including tests) can control the
 * listening socket and close it. Does NOT install process signal handlers;
 * those are only installed by the entrypoint below.
 *
 * @param {object} [options]
 * @param {number} [options.port] - The port to listen on.
 * @param {string} [options.host] - The host to bind to.
 * @param {Function} [options.onError] - Called with (error, message) when the
 *   server fails, for example when the port is already in use. The process is
 *   never killed by this function: the caller decides what to do.
 */
/**
 * Set by the entrypoint once `checkStartupReadiness()` has passed. In production
 * the socket must never be opened before that guard (which includes the
 * monetary compatibility gate). Tests run with NODE_ENV != 'production', so a
 * direct `startServer()` call in a test is unaffected.
 */
let startupReadinessChecked = false;

export function startServer({ port = env.PORT, host = env.HOST, onError = null } = {}) {
  // Defence in depth: refuse a production start that bypassed the readiness
  // (database structure + monetary compatibility) check.
  if (env.NODE_ENV === 'production' && !startupReadinessChecked) {
    throw new Error(
      'refusing to start: the startup database/monetary readiness check was not performed. ' +
      'Start the application through src/index.js so checkStartupReadiness() runs first.',
    );
  }

  // Backups require a local file database. Fail fast at startup with a clear
  // message instead of silently skipping backups on a remote libSQL DB.
  assertLocalDatabase();

  const app = createApp();

  // The services are started before the socket, so that nothing announces a
  // running shop before the application can actually work.
  startBackupScheduler();

  const server = app.listen(port, host, () => {
    const addr = server.address();
    logger.info(
      `backend listening on http://${addr.address}:${addr.port} (${env.NODE_ENV})`,
    );
    // The operational health is reported AFTER the server listens.
    const database = getDatabaseHealthSummary();
    logger.info(
      `database: compatible=${database.compatible} missing=${database.missing} `
      + `pendingMigrations=${database.pendingMigrations}`,
    );
  });

  // The port may be occupied. The error is handled here so that the process
  // does not die with a raw stack trace, and so that the process that holds
  // the port is never touched.
  server.on('error', (err) => {
    const message = describeServerError(err, { port, host });
    if (err?.code === 'EADDRINUSE') {
      // A port conflict is an expected situation: the message is enough.
      logger.error(message);
    } else {
      // Any other error keeps its stack: it is a defect that has to be seen.
      logger.error(message, err);
    }
    if (typeof onError === 'function') onError(err, message);
  });

  return server;
}

// Only start listening when this file is run directly as the entrypoint.
// Tests import startServer and manage the server themselves.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Refuse to run on a Node version the application does not support. This is
  // the first check, before the database is opened or any service starts.
  if (!isNodeVersionSupported(process.version)) {
    console.error(nodeVersionErrorMessage(process.version));
    process.exit(1);
  }

  // The database has to be usable before the shop is served. A database that
  // is missing, or that misses tables or columns, is refused; a migration
  // history that is out of sync is reported loudly but does not stop the
  // application.
  const readiness = await checkStartupReadiness();
  reportDatabaseHealth(readiness.health);
  for (const warning of readiness.warnings) logger.warn(warning);

  if (!readiness.ok) {
    for (const error of readiness.errors) logger.error(error);
    logger.error('The server was NOT started.');
    process.exit(1);
  }

  // The readiness/monetary guard passed; the gate in startServer() may open.
  startupReadinessChecked = true;

  const server = startServer({
    port: env.PORT,
    host: env.HOST,
    // A failed start must not leave a half-started shop behind.
    onError: () => process.exit(1),
  });

  function shutdown(signal) {
    logger.info(`received ${signal}; closing server`);
    server.close(() => {
      process.exit(0);
    });
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
