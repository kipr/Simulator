import Db, { KEEPALIVE_MAX_BYTES } from '../../src/db/Db';

describe('Db.set keepalive', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  function db(): Db {
    return new Db('http://example.test/api', {
      token: async () => 'token',
      auth: () => null,
    } as never);
  }

  it('sends keepalive for a small save and falls back when the body is over 64 KB', async () => {
    const client = db();

    await client.set({ collection: 'challenge_completion', id: 'small' }, { code: 'int main(){return 0;}' }, false, {
      keepalive: true,
    });
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);

    await client.set(
      { collection: 'challenge_completion', id: 'large' },
      { blob: 'x'.repeat(KEEPALIVE_MAX_BYTES) },
      false,
      { keepalive: true },
    );
    expect(fetchMock.mock.calls[1][1].keepalive).toBeUndefined();

    await client.set({ collection: 'challenge_completion', id: 'plain' }, { code: 'x' });
    expect(fetchMock.mock.calls[2][1].keepalive).toBeUndefined();
  });

  it('passes the save abort signal to fetch', async () => {
    const controller = new AbortController();
    await db().set({ collection: 'challenge_completion', id: 'cancel' }, {}, false, { signal: controller.signal });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });
});
