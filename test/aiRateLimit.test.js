/* eslint-env node, jest */

const http = require('node:http');
const express = require('express');
const createAiRouter = require('../ai');

jest.mock('../logger', () => ({
  logAiRequest: jest.fn(),
  logError: jest.fn(),
}));

jest.mock('../metrics', () => ({
  trackSessionInteraction: jest.fn(),
  ai: {
    counter: { inc: jest.fn() },
    duration: { observe: jest.fn() },
  },
}));

const localFetch = global.fetch;
const rateLimitError = { error: 'Too many requests, please try again later.' };

let server;
let verifyIdToken;
let providerFetch;

async function complete(token) {
  const response = await localFetch(
    `http://127.0.0.1:${server.address().port}/api/ai/completion`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello' }] }),
    },
  );
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
}

function expectOneMinuteRetry(response) {
  const retryAfter = Number(response.headers.get('retry-after'));
  expect(retryAfter).toBeGreaterThanOrEqual(55);
  expect(retryAfter).toBeLessThanOrEqual(60);
}

beforeEach(async () => {
  verifyIdToken = jest.fn(async (token) => ({
    uid: token === 'bob-token' ? 'bob' : 'alice',
  }));
  providerFetch = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({ content: [{ text: 'Hello' }] }),
  });

  const app = express();
  app.use(express.json());
  app.use('/api/ai', createAiRouter({ verifyIdToken }, {
    claude: { apiKey: 'test-key', prompt: { headers: [] } },
  }));
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  if (server?.listening) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('AI quotas are keyed by verified UID, not bearer token or shared IP', async () => {
  for (let i = 0; i < 20; i++) {
    expect((await complete('alice-token')).status).toBe(200);
  }

  const limited = await complete('alice-refreshed-token');
  expect(limited.status).toBe(429);
  expect(limited.body).toEqual(rateLimitError);
  expect(limited.headers.get('ratelimit-limit')).toBe('20');
  expectOneMinuteRetry(limited);
  expect(providerFetch).toHaveBeenCalledTimes(20);

  const otherUser = await complete('bob-token');
  expect(otherUser.status).toBe(200);
  expect(otherUser.headers.get('ratelimit-remaining')).toBe('19');
  expect(providerFetch).toHaveBeenCalledTimes(21);
});

test('the shared IP guard counts unauthenticated requests and stops requests before verification', async () => {
  for (let i = 0; i < 119; i++) {
    expect((await complete()).status).toBe(401);
  }
  expect((await complete('alice-token')).status).toBe(200);

  const limited = await complete('bob-token');
  expect(limited.status).toBe(429);
  expect(limited.body).toEqual(rateLimitError);
  expect(limited.headers.get('ratelimit-limit')).toBe('120');
  expectOneMinuteRetry(limited);
  expect(verifyIdToken.mock.calls).toEqual([['alice-token']]);
  expect(providerFetch).toHaveBeenCalledTimes(1);
});

test('a verified token without a UID is rejected before reaching the provider', async () => {
  verifyIdToken.mockResolvedValueOnce({});

  const response = await complete('no-uid-token');
  expect(response.status).toBe(401);
  expect(providerFetch).not.toHaveBeenCalled();
});
