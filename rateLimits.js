/* eslint-env node */

const express = require('express');
const { stat } = require('fs/promises');
const path = require('path');
const RateLimit = require('express-rate-limit');
const metrics = require('./metrics');
const { logRateLimit } = require('./logger');

// A classroom can share one IP, so traffic is split into separate per-IP
// buckets and one kind of request can't spend another's quota:
//
// - backend: /api (including the database proxy), /compile and /feedback
// - asset: existing non-HTML public files fetched with GET or HEAD
// - page: everything else, including HTML pages, app routes, missing files,
//   directories and requests with other methods

// Matches /api, /compile and /feedback the way Express matches mount paths:
// case-insensitive, whole path segments only.
const BACKEND_PATH = /^\/(?:api|compile|feedback)(?:\/|$)/i;

const isBackendRequest = (req) => BACKEND_PATH.test(req.path);

// Match express.static's direct file lookup: decode before normalizing.
const getAssetPath = (pathname, root, dotfiles) => {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return;
  }
  if (decoded.includes('\0')) return;

  const relative = decoded ? path.normalize(`.${path.sep}${decoded}`) : '';
  // Paths ending in a separator are not direct file requests. Don't rely on
  // stat() to reject them before charging the asset bucket.
  if (relative.endsWith(path.sep)) return;
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(relative)) return;
  if (
    dotfiles !== 'allow' &&
    relative.split(path.sep).some((part) => part.startsWith('.') && part !== '.')
  ) return;

  const file = path.resolve(root, relative);
  const rootRelative = path.relative(root, file);
  if (rootRelative.startsWith('..') || path.isAbsolute(rootRelative)) return;
  return /\.html?[\\/]*$/i.test(file) ? undefined : file;
};

/**
 * Creates the rate limiting middleware. Mount it before body parsing and
 * before any route that does backend work.
 * @param {Object} options
 * @param {Array<{mount: string, root: string, options?: Object}>} options.publicFiles
 *   express.static mounts whose non-HTML files are public assets
 * @param {number} [options.windowMs] Length of the rate limit window
 * @param {number} [options.limit] Requests per window per IP for page and backend, each
 * @param {number} [options.assetLimit] Requests per window per IP for public files
 * @returns {express.Router}
 */
function createRateLimits({
  publicFiles,
  windowMs = 15 * 60 * 1000,
  limit = 1000,
  assetLimit = 5000,
}) {
  if (!Number.isSafeInteger(assetLimit) || assetLimit < 1) {
    throw new TypeError('ASSET_RATE_LIMIT must be a positive integer');
  }

  const createLimiter = (name, bucketLimit, skip) =>
    RateLimit({
      windowMs,
      limit: bucketLimit,
      skip,
      handler: (req, res) => {
        metrics.rateLimit.hits.inc({ limiter: name });
        logRateLimit({
          limiter: name,
          endpoint: req.originalUrl.split('?')[0],
          ip: req.ip,
          userId: req.user?.uid,
        });
        res.status(429).json({
          error: 'Too many requests, please try again later.',
        });
      },
    });

  // Find a file before charging the asset bucket. Misses still reach the page
  // limiter, and hits still use express.static for HTTP caching and ranges.
  const assets = express.Router();
  const limitAsset = createLimiter('asset', assetLimit);
  for (const { mount, root, options } of publicFiles) {
    const absoluteRoot = path.resolve(root);
    const serve = express.static(absoluteRoot, {
      ...options,
      extensions: false,
      index: false,
      redirect: false,
    });
    assets.use(mount, async (req, res, next) => {
      // Express supplies '/' for a bare mount, including single-file mounts.
      const pathname = req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')
        ? ''
        : req.path;
      const file = getAssetPath(pathname, absoluteRoot, options?.dotfiles);
      if (!file) return next();
      try {
        if (!(await stat(file)).isFile()) return next();
      } catch (err) {
        if (['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(err.code)) return next();
        return next(err);
      }
      // If the file disappears between lookup and serving, exit the asset pass
      // so the same request can't spend its asset quota again at another mount.
      return limitAsset(req, res, (err) => {
        if (err) return next(err);
        return serve(req, res, (serveErr) => next(serveErr || 'router'));
      });
    });
  }

  const router = express.Router();
  router.use(createLimiter('backend', limit, (req) => !isBackendRequest(req)));
  router.use((req, res, next) => {
    if (
      isBackendRequest(req) ||
      (req.method !== 'GET' && req.method !== 'HEAD')
    ) {
      return next();
    }
    assets(req, res, next);
  });
  router.use(createLimiter('page', limit, isBackendRequest));
  return router;
}

module.exports = createRateLimits;
