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
  write('dist/js/app.js', 'app');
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
  app.use(metrics.metricsMiddleware);
  app.use(createRateLimits({ publicFiles, windowMs: 60000, limit: LIMIT }));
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
const send = (method, requestPath) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        method,
        path: requestPath,
        agent: false,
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

const get = (requestPath) => send('GET', requestPath);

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
  };
};

describe('public files', () => {
  it('are served without spending either budget', async () => {
    const requests = [];
    for (let i = 0; i < LIMIT * 2; i++) {
      requests.push(
        ['GET', '/static/icons/icon.png'],
        ['HEAD', '/static/icons/icon.png'],
        ['GET', '/js/app.js'],
        ['GET', '/favicon.ico'],
      );
    }
    expect(await spentBy(...requests)).toEqual({ page: 0, backend: 0 });
  });

  it('keep their cache and cross-origin isolation headers', async () => {
    const icon = await get('/static/icons/icon.png');
    expect(icon.status).toBe(200);
    expect(icon.body).toBe('png');
    expect(icon.headers['cache-control']).toBe('public, max-age=60');
    expect(icon.headers['x-ratelimit-remaining']).toBeUndefined();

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
    ['a file below /favicon.ico', 'GET', '/favicon.ico/x'],
    ['an undecodable path', 'GET', '/static/%E0%A4%A'],
    ['POST to a public file', 'POST', '/static/icons/icon.png'],
    ['PUT to a public file', 'PUT', '/js/app.js'],
    ['DELETE to a public file', 'DELETE', '/favicon.ico'],
    ['a path that only starts like /api', 'GET', '/apix'],
    ['a path that only starts like /compile', 'POST', '/compiler'],
  ])('spend the page budget: %s', async (_, method, requestPath) => {
    expect(await spentBy([method, requestPath])).toEqual({
      page: 1,
      backend: 0,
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
    });
  });

  it('do not let a file in dist shadow the API', async () => {
    const response = await get('/api/data.json');
    expect(JSON.parse(response.body)).toEqual({
      handler: 'api',
      path: '/data.json',
    });
    expect(await spentBy()).toEqual({ page: 0, backend: 1 });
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

describe('rate limit responses', () => {
  it.each([
    ['page', 'GET', '/'],
    ['backend', 'POST', '/compile'],
  ])('report the %s limiter', async (limiter, method, requestPath) => {
    for (let i = 0; i < LIMIT; i++) {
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
    for (const requestPath of ['/x/1', '/static/missing.png', '/api/x/1', '/api/x/2']) {
      expect((await get(requestPath)).status).toBe(429);
    }

    const hits = await metrics.rateLimit.hits.get();
    expect(hits.values).toHaveLength(2);
    expect(hits.values).toEqual(expect.arrayContaining([
      { labels: { limiter: 'page' }, value: 2 },
      { labels: { limiter: 'backend' }, value: 2 },
    ]));

    const duration = await metrics.register.getSingleMetric('http_request_duration_seconds').get();
    const rejectedCounts = duration.values.filter(({ metricName, labels }) =>
      metricName === 'http_request_duration_seconds_count' && labels.status_code === 429,
    );
    expect(rejectedCounts).toEqual([
      {
        metricName: 'http_request_duration_seconds_count',
        labels: { method: 'GET', path: 'rate_limited', status_code: 429 },
        value: 4,
      },
    ]);
  });
});
