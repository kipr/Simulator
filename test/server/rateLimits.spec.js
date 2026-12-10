/* eslint-env node, jest */

const express = require('express');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');


const metrics = require('../../metrics');
const { logger } = require('../../logger');
const createRateLimits = require('../../rateLimits');

const LIMIT = 5;
const ASSET_LIMIT = 7;
const WASM = '\0asm\x01\0\0\0';

let root;
let publicFiles;
let server;
let warn;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-limits-'));
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  write('static/icons/icon.png', 'png');
  write('static/page.html', '<html>static page</html>');
  write('static/models/.gitkeep', '');
  write('cpython/python.wasm', WASM);
  write('dist/js/app.js', 'app');
  write('dist/cpython/python.wasm', 'shadowed');
  write('dist/index.html', '<html>index</html>');
  write('dist/login.html', '<html>login</html>');
  // A file that would shadow the API if the asset pass ignored backend paths.
  write('dist/api/data.json', '{"from":"dist"}');

  // Mirrors the kinds of mounts express.js uses: a single-file root, a
  // directory with a cache lifetime, and dist with cross-origin isolation.
  const setHeaders = (res) => res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  publicFiles = [
    { mount: '/favicon.ico', root: path.join(root, 'static/icons/icon.png'), options: { maxAge: 60000 } },
    { mount: '/static', root: path.join(root, 'static'), options: { maxAge: 60000 } },
    { mount: '/cpython', root: path.join(root, 'cpython') },
    { mount: '/dist', root: path.join(root, 'dist'), options: { setHeaders } },
    { mount: '/', root: path.join(root, 'dist'), options: { setHeaders } },
  ];
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  metrics.register.resetMetrics();

  // Same order as express.js: metrics, limits, backend routes, then the
  // public files again for HTML and directories, then the app catch-all.
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(metrics.metricsMiddleware);
  app.use(createRateLimits({ publicFiles, windowMs: 60000, limit: LIMIT, assetLimit: ASSET_LIMIT }));
  app.use('/api', (req, res) => res.json({ handler: 'api', path: req.path }));
  app.post('/compile', (req, res) => res.json({ handler: 'compile' }));
  app.post('/feedback', (req, res) => res.json({ handler: 'feedback' }));
  for (const { mount, root: fileRoot, options } of publicFiles) {
    app.use(mount, express.static(fileRoot, options));
  }
  app.use('*', (req, res) => res.type('html').send('<html>app</html>'));

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
});

afterEach(async () => {
  warn.mockRestore();
  await new Promise((resolve) => server.close(resolve));
});

// Uses http.request rather than fetch so paths are sent exactly as written.
const send = (method, requestPath, headers) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        method,
        path: requestPath,
        agent: false,
        headers,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, headers: res.headers, body }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });

const get = (requestPath, headers) => send('GET', requestPath, headers);

// Sends the requests, then reports how many of them each bucket counted.
// Each probe spends one request from its own bucket.
const spentBy = async (...requests) => {
  for (const [method, requestPath] of requests) {
    await send(method, requestPath);
  }
  const remaining = async (method, requestPath) =>
    Number((await send(method, requestPath)).headers['x-ratelimit-remaining']);
  return {
    page: LIMIT - 1 - (await remaining('GET', '/')),
    backend: LIMIT - 1 - (await remaining('POST', '/compile')),
    asset: ASSET_LIMIT - 1 - (await remaining('GET', '/js/app.js')),
  };
};

describe('public files', () => {
  it('spend only the shared asset budget', async () => {
    expect(await spentBy(
      ['GET', '/static/icons/icon.png'],
      ['HEAD', '/static/icons/icon.png'],
      ['GET', '/js/app.js'],
      ['GET', '/dist/js/app.js'],
      ['GET', '/favicon.ico?cache=1'],
      ['GET', '/cpython/python.wasm'],
    )).toEqual({ page: 0, backend: 0, asset: 6 });
  });

  it('rejects repeated WASM downloads before serving the file or falling through', async () => {
    for (let i = 0; i < ASSET_LIMIT; i++) {
      const response = await get('/cpython/python.wasm');
      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe('application/wasm');
      expect(response.body).toBe(WASM);
      expect(response.headers['x-ratelimit-remaining']).toBe(String(ASSET_LIMIT - i - 1));
    }

    const rejected = await get('/cpython/python.wasm?cache=1');
    expect(rejected.status).toBe(429);
    expect(JSON.parse(rejected.body)).toEqual({
      error: 'Too many requests, please try again later.',
    });
    expect(rejected.headers['cache-control']).toBeUndefined();
    expect(rejected.headers['content-type']).toMatch(/^application\/json/);

    expect((await get('/dist/js/app.js')).status).toBe(429);
    expect((await get('/static/icons/icon.png')).status).toBe(429);
    expect((await get('/')).status).toBe(200);
    expect((await send('POST', '/compile')).status).toBe(200);

    const otherIp = await get('/cpython/python.wasm', { 'X-Forwarded-For': '192.0.2.1' });
    expect(otherIp.status).toBe(200);
    expect(otherIp.headers['x-ratelimit-remaining']).toBe(String(ASSET_LIMIT - 1));
  });

  it('counts conditional and range requests without altering their responses', async () => {
    const first = await get('/cpython/python.wasm');
    const conditional = await get('/cpython/python.wasm', { 'If-None-Match': first.headers.etag });
    expect(conditional.status).toBe(304);
    expect(conditional.headers['x-ratelimit-remaining']).toBe(String(ASSET_LIMIT - 2));

    const partial = await get('/cpython/python.wasm', { Range: 'bytes=0-3' });
    expect(partial.status).toBe(206);
    expect(partial.headers['content-range']).toBe(`bytes 0-3/${WASM.length}`);
    expect(partial.body).toBe(WASM.slice(0, 4));
    expect(partial.headers['x-ratelimit-remaining']).toBe(String(ASSET_LIMIT - 3));
  });

  it('keep their cache and cross-origin isolation headers', async () => {
    const icon = await get('/static/icons/icon.png');
    expect(icon.status).toBe(200);
    expect(icon.body).toBe('png');
    expect(icon.headers['cache-control']).toBe('public, max-age=60');
    expect(icon.headers['x-ratelimit-limit']).toBe(String(ASSET_LIMIT));

    const app = await get('/js/app.js');
    expect(app.status).toBe(200);
    expect(app.headers['cross-origin-opener-policy']).toBe('same-origin');
  });

  it('include /favicon.ico as an image', async () => {
    const favicon = await get('/favicon.ico');
    expect(favicon.status).toBe(200);
    expect(favicon.headers['content-type']).toBe('image/png');
    expect(favicon.body).toBe('png');
  });

  it('are still served when both budgets are exhausted', async () => {
    for (let i = 0; i < LIMIT; i++) {
      await get('/');
      await send('POST', '/compile');
    }
    expect((await get('/')).status).toBe(429);
    expect((await send('POST', '/compile')).status).toBe(429);
    expect((await get('/static/icons/icon.png')).status).toBe(200);
    expect((await get('/js/app.js')).status).toBe(200);
  });
});

describe('requests that are not public files', () => {
  it.each([
    ['a missing file', 'GET', '/static/icons/missing.png'],
    ['a missing file under the root mount', 'GET', '/js/missing.js'],
    ['the app root', 'GET', '/'],
    ['an HTML file', 'GET', '/login.html'],
    ['an HTML file in a public directory', 'GET', '/static/page.html'],
    ['an HTML file with an encoded path', 'GET', '/index%2Ehtml'],
    ['an HTML file with a dot segment', 'GET', '/index.html/.'],
    ['an HTML file with uppercase letters', 'GET', '/INDEX.HTML'],
    ['a directory', 'GET', '/static/models'],
    ['a dotfile', 'GET', '/static/models/.gitkeep'],
    ['a trailing slash on a file', 'GET', '/js/app.js/'],
    ['an encoded trailing slash on a file', 'GET', '/js/app.js%2F'],
    ['a trailing slash on a single-file mount', 'GET', '/favicon.ico/'],
    ['a trailing slash before a query on a single-file mount', 'HEAD', '/favicon.ico/?cache=1'],
    ['a file below /favicon.ico', 'GET', '/favicon.ico/x'],
    ['an undecodable path', 'GET', '/static/%E0%A4%A'],
    ['an overlong filename', 'GET', `/static/${'x'.repeat(256)}.png`],
    ['POST to a public file', 'POST', '/static/icons/icon.png'],
    ['PUT to a public file', 'PUT', '/js/app.js'],
    ['DELETE to a public file', 'DELETE', '/favicon.ico'],
    ['a path that only starts like /api', 'GET', '/apix'],
    ['a path that only starts like /compile', 'POST', '/compiler'],
  ])('spend the page budget: %s', async (_, method, requestPath) => {
    expect(await spentBy([method, requestPath])).toEqual({
      page: 1,
      backend: 0,
      asset: 0,
    });
  });

  it.each([
    ['/api', 'GET', '/api'],
    ['an /api route', 'GET', '/api/scenes'],
    ['an /api route with uppercase letters', 'GET', '/API/scenes'],
    ['/api with a static-looking path', 'GET', '/api/static/icons/icon.png'],
    ['/compile', 'POST', '/compile'],
    ['/compile with uppercase letters', 'POST', '/COMPILE'],
    ['GET /compile', 'GET', '/compile'],
    ['/feedback', 'POST', '/feedback'],
  ])('spend the backend budget: %s', async (_, method, requestPath) => {
    expect(await spentBy([method, requestPath])).toEqual({
      page: 0,
      backend: 1,
      asset: 0,
    });
  });

  it('do not let a file in dist shadow the API', async () => {
    const response = await get('/api/data.json');
    expect(JSON.parse(response.body)).toEqual({
      handler: 'api',
      path: '/data.json',
    });
    expect(await spentBy()).toEqual({ page: 0, backend: 1, asset: 0 });
  });
});

describe('separate budgets', () => {
  it('exhausting the page budget does not block the backend', async () => {
    for (let i = 0; i < LIMIT; i++) {
      expect((await get(i % 2 ? '/login' : '/')).status).toBe(200);
    }
    expect((await get('/')).status).toBe(429);
    expect((await get('/some/app/route')).status).toBe(429);

    expect((await send('POST', '/compile')).status).toBe(200);
    expect((await get('/api/scenes')).status).toBe(200);
    expect((await send('POST', '/feedback')).status).toBe(200);
  });

  it('exhausting the backend budget does not block pages', async () => {
    const backend = [
      ['POST', '/compile'],
      ['GET', '/api/scenes'],
      ['POST', '/feedback'],
    ];
    for (let i = 0; i < LIMIT; i++) {
      const [method, requestPath] = backend[i % backend.length];
      expect((await send(method, requestPath)).status).toBe(200);
    }
    expect((await send('POST', '/compile')).status).toBe(429);
    expect((await get('/api/scenes')).status).toBe(429);

    expect((await get('/')).status).toBe(200);
    expect((await get('/login')).status).toBe(200);
  });
});

describe('HTTP request metrics', () => {
  it('groups static files and app fallback responses under a fixed path label', async () => {
    for (const requestPath of ['/random-1', '/random-2']) {
      const response = await get(requestPath);
      expect(response.status).toBe(200);
      expect(response.body).toBe('<html>app</html>');
    }
    const asset = await get('/js/app.js');
    expect(asset.status).toBe(200);
    expect(asset.body).toBe('app');
    expect((await send('POST', '/COMPILE')).status).toBe(200);

    const duration = await metrics.register.getSingleMetric('http_request_duration_seconds').get();
    const counts = duration.values.filter(({ metricName }) =>
      metricName === 'http_request_duration_seconds_count',
    );
    expect(counts).toEqual([
      {
        metricName: 'http_request_duration_seconds_count',
        labels: { method: 'GET', path: 'unmatched', status_code: 200 },
        value: 3,
      },
      {
        metricName: 'http_request_duration_seconds_count',
        labels: { method: 'POST', path: '/compile', status_code: 200 },
        value: 1,
      },
    ]);
  });
});

describe('rate limit responses', () => {
  it.each([
    ['page', 'GET', '/', LIMIT],
    ['backend', 'POST', '/compile', LIMIT],
    ['asset', 'GET', '/cpython/python.wasm', ASSET_LIMIT],
  ])('report the %s limiter', async (limiter, method, requestPath, limit) => {
    for (let i = 0; i < limit; i++) {
      await send(method, requestPath);
    }
    expect(warn).not.toHaveBeenCalled();

    const response = await send(method, requestPath);
    expect(response.status).toBe(429);
    expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
    expect(JSON.parse(response.body)).toEqual({
      error: 'Too many requests, please try again later.',
    });

    expect(warn).toHaveBeenCalledTimes(1);
    const [message, fields] = warn.mock.calls[0];
    expect(message).toBe('Rate limit hit');
    expect(fields).toMatchObject({
      type: 'rate_limit',
      limiter,
      endpoint: requestPath,
    });
    expect(fields.ip_address).toMatch(/^[0-9a-f]{16}$/);
  });

  it('records rejected requests without a metric series per path', async () => {
    for (let i = 0; i < LIMIT; i++) {
      expect((await get('/')).status).toBe(200);
      expect((await get('/api')).status).toBe(200);
    }
    for (let i = 0; i < ASSET_LIMIT; i++) {
      expect((await get('/cpython/python.wasm')).status).toBe(200);
    }
    for (const requestPath of [
      '/x/1', '/static/missing.png', '/api/x/1', '/api/x/2', '/cpython/python.wasm', '/dist/js/app.js',
    ]) {
      expect((await get(requestPath)).status).toBe(429);
    }

    const hits = await metrics.rateLimit.hits.get();
    expect(hits.values).toHaveLength(3);
    expect(hits.values).toEqual(expect.arrayContaining([
      { labels: { limiter: 'page' }, value: 2 },
      { labels: { limiter: 'backend' }, value: 2 },
      { labels: { limiter: 'asset' }, value: 2 },
    ]));

    const duration = await metrics.register.getSingleMetric('http_request_duration_seconds').get();
    const rejectedCounts = duration.values.filter(({ metricName, labels }) =>
      metricName === 'http_request_duration_seconds_count' && labels.status_code === 429,
    );
    expect(rejectedCounts).toEqual([
      {
        metricName: 'http_request_duration_seconds_count',
        labels: { method: 'GET', path: 'rate_limited', status_code: 429 },
        value: 6,
      },
    ]);
  });
});
