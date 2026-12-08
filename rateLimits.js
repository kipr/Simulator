/* eslint-env node */

const express = require('express');
const path = require('path');
const RateLimit = require('express-rate-limit');
const metrics = require('./metrics');
const { logRateLimit } = require('./logger');

// A classroom can share one IP, so traffic is split into separate per-IP
// buckets and one kind of request can't spend another's quota:
//
// - backend: /api (including the database proxy), /compile and /feedback
// - public files: existing non-HTML files fetched with GET or HEAD; not limited
// - page: everything else, including HTML pages, app routes, missing files,
//   directories and requests with other methods

// Matches /api, /compile and /feedback the way Express matches mount paths:
// case-insensitive, whole path segments only.
const BACKEND_PATH = /^\/(?:api|compile|feedback)(?:\/|$)/i;

const isBackendRequest = (req) => BACKEND_PATH.test(req.path);

// Resolves a mount-relative path the way `send` does (decode, then normalize),
// so variants such as /index%2Ehtml or /index.html/. are still seen as HTML.
const isAssetPath = (relativePath) => {
  let decoded;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch {
    return false;
  }
  const resolved = path.posix.normalize(`./${decoded}`).replace(/\/+$/, '');
  return !/\.html?$/i.test(resolved);
};

/**
 * Creates the rate limiting middleware. Mount it before body parsing and
 * before any route that does backend work.
 * @param {Object} options
 * @param {Array<{mount: string, root: string, options?: Object}>} options.publicFiles
 *   express.static mounts whose non-HTML files are public assets
 * @param {number} [options.windowMs] Length of the rate limit window
 * @param {number} [options.limit] Requests per window per IP, for each bucket
 * @returns {express.Router}
 */
function createRateLimits({
  publicFiles,
  windowMs = 15 * 60 * 1000,
  limit = 1000,
}) {
  const createLimiter = (name, skip) =>
    RateLimit({
      windowMs,
      limit,
      skip,
      handler: (req, res) => {
        metrics.rateLimit.hits.inc({ endpoint: req.path });
        logRateLimit({
          limiter: name,
          endpoint: req.path,
          ip: req.ip,
          userId: req.user?.uid,
        });
        res.status(429).json({
          error: 'Too many requests, please try again later.',
        });
      },
    });

  // Serves regular files only: no directory indexes or redirects, and no HTML.
  // Whatever isn't served here falls through to the page limiter.
  const assets = express.Router();
  for (const { mount, root, options } of publicFiles) {
    const serve = express.static(root, {
      ...options,
      index: false,
      redirect: false,
    });
    assets.use(mount, (req, res, next) =>
      (isAssetPath(req.path) ? serve(req, res, next) : next()),
    );
  }

  const router = express.Router();
  router.use(createLimiter('backend', (req) => !isBackendRequest(req)));
  router.use((req, res, next) => {
    if (
      isBackendRequest(req) ||
      (req.method !== 'GET' && req.method !== 'HEAD')
    ) {
      return next();
    }
    assets(req, res, next);
  });
  router.use(createLimiter('page', isBackendRequest));
  return router;
}

module.exports = createRateLimits;
