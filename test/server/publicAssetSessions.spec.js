/* eslint-env node, jest */

const express = require('express');
const { MemoryStore } = require('express-session');
const { once } = require('events');
const http = require('http');

jest.mock('../../config', () => ({
  get: () => ({
    server: { port: 0, dependencies: {}, assetRateLimit: 2 },
    caching: { staticMaxAge: 60000 },
    dbUrl: 'http://localhost',
    firebase: {},
    mailgun: { apiKey: 'unused' },
    claude: { prompt: { headers: [] } },
  }),
}));
jest.mock('../../firebaseAuth', () => ({ FirebaseTokenManager: jest.fn() }));
jest.mock('firebase-admin', () => ({ apps: [{}], firestore: () => ({}) }));

let server;

beforeAll(async () => {
  const listen = express.application.listen;
  const bindToLoopback = jest.spyOn(express.application, 'listen').mockImplementation(function (port, callback) {
    server = listen.call(this, port, '127.0.0.1', callback);
    return server;
  });
  try {
    require('../../express');
    await once(server, 'listening');
  } finally {
    bindToLoopback.mockRestore();
  }
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

afterEach(() => jest.restoreAllMocks());

const request = (method, path) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path, agent: false }, (res) => {
    res.on('error', reject);
    res.on('end', () => resolve(res));
    res.resume();
  });
  req.on('error', reject);
  req.end();
});

it('serves and rate-limits cookieless public asset requests without storing sessions', async () => {
  const storeSession = jest.spyOn(MemoryStore.prototype, 'set');
  for (const method of ['GET', 'HEAD']) {
    const res = await request(method, '/static/icons/favicon-32x32.png');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['x-ratelimit-limit']).toBe('2');
  }
  const limited = await request('GET', '/favicon.ico');
  expect(limited.statusCode).toBe(429);
  expect(limited.headers['set-cookie']).toBeUndefined();
  expect(storeSession).not.toHaveBeenCalled();
});

it('still initializes a CSRF session on a non-asset GET', async () => {
  const storeSession = jest.spyOn(MemoryStore.prototype, 'set');
  const res = await request('GET', '/metrics');
  expect(res.statusCode).toBe(200);
  expect(res.headers['set-cookie'][0]).toMatch(/^kipr_session=/);
  expect(storeSession.mock.calls[0][1]).toMatchObject({ _csrfSecret: expect.any(String) });
});
