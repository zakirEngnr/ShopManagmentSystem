import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { resolveUploadDir } from './services/upload.service.js';
import { IMAGE_NAME_RE } from './middleware/upload.js';
import apiRoutes from './routes/index.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';

// FIX: Allow JSON.stringify to handle BigInt values returned by Prisma 7
BigInt.prototype.toJSON = function () {
  return this.toString();
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * The production build of the frontend, as this backend serves it.
 */
export const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');

/**
 * The entrypoint of the production build of the frontend.
 */
export const FRONTEND_INDEX = path.join(FRONTEND_DIST, 'index.html');

/**
 * Inspect the production build of the frontend.
 *
 * The backend serves the application UI from this directory. A build that is
 * missing or unreadable means the shop opens a JSON 404 instead of its
 * interface, so the state of the build has to be known BEFORE the server
 * starts listening.
 *
 * Nothing is created and nothing is written here: the build is only read.
 *
 * @param {object} [options]
 * @param {string} [options.indexPath] - The entrypoint to inspect.
 * @returns {{ok: boolean, exists: boolean, isFile: boolean, readable: boolean, path: string, reason: string|null}}
 */
export function inspectFrontendBuild(options = {}) {
  const indexPath = options.indexPath ?? FRONTEND_INDEX;

  let stat;
  try {
    stat = fs.statSync(indexPath);
  } catch {
    return {
      ok: false, exists: false, isFile: false, readable: false, path: indexPath, reason: 'missing',
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false, exists: true, isFile: false, readable: false, path: indexPath, reason: 'not-a-file',
    };
  }

  let readable = false;
  try {
    fs.accessSync(indexPath, fs.constants.R_OK);
    readable = true;
  } catch {
    readable = false;
  }

  if (!readable) {
    return {
      ok: false, exists: true, isFile: true, readable: false, path: indexPath, reason: 'not-readable',
    };
  }

  return {
    ok: true, exists: true, isFile: true, readable: true, path: indexPath, reason: null,
  };
}

// Inside app.use('/uploads', ...) Express strips the mount prefix, so req.path
// is '/<name>' (not '/uploads/<name>'). Match the image name only.
const uploadFileRe = new RegExp('^\\/(?:' + IMAGE_NAME_RE.source.slice(1, -1) + ')$');

export function createApp() {
  const app = express();
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const uploadDir = resolveUploadDir();

  // 1) Guard on /uploads: only GET/HEAD of /uploads/<valid image name>.
  //    Blocks traversal, dotfiles, directory listings, non-image files and
  //    any non-GET/HEAD method with a fixed 404 body (no paths leak).
  app.use('/uploads', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(404).json({ ok: false, error: { message: 'Not found' } });
      return;
    }
    if (!uploadFileRe.test(req.path)) {
      res.status(404).json({ ok: false, error: { message: 'Not found' } });
      return;
    }
    next();
  });

  // 2) Serve uploaded images with restrictive headers.
  app.use(
    '/uploads',
    express.static(uploadDir, {
      index: false,
      dotfiles: 'deny',
      redirect: false,
      fallthrough: true,
      setHeaders: (res) => {
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );

  // 3) Final fixed 404 for /uploads (missing file, etc.) — never an error
  //    object, so no filesystem path can reach errorHandler.
  app.use('/uploads', (req, res) => {
    res.status(404).json({ ok: false, error: { message: 'Not found' } });
  });

  app.use('/api', apiRoutes);
  app.use(express.static(FRONTEND_DIST));

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return next();
    }

    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
      return next();
    }

    if (path.extname(req.path)) {
      return next();
    }

    return res.sendFile(path.join(FRONTEND_DIST, 'index.html'), (error) => {
      if (error) {
        if (error.code === 'ENOENT') {
          return next();
        }
        return next(error);
      }
      return undefined;
    });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

export default createApp;