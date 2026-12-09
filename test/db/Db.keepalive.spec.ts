import Db, { KEEPALIVE_MAX_BYTES } from '../../src/db/Db';
import CompletionSaves from '../../src/state/reducer/completionSaves';

describe('Db.set keepalive', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
  });

  const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  afterEach(nextTask);

  function db(): Db {
    return new Db('http://example.test/api', {
      token: async () => 'token',
      cachedToken: () => 'token',
      auth: () => null,
    });
  }

  it('starts a keepalive save synchronously without waiting for Firebase auth', async () => {
    const token = jest.fn(() => new Promise<string>(() => undefined));
    const client = new Db('http://example.test/api', {
      token, cachedToken: () => 'cached', auth: () => null,
    });

    const save = client.set({ collection: 'challenge_completion', id: 'closing' }, {}, false, { keepalive: true });

    expect(token).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer cached');
    await save;
  });

  it.each([
    { keepalive: false, cached: 'cached' },
    { keepalive: true, cached: undefined },
  ])('uses normal auth when keepalive is $keepalive and cached token is $cached', async ({ keepalive, cached }) => {
    const token = jest.fn().mockResolvedValue('fresh');
    const client = new Db('http://example.test/api', {
      token, cachedToken: () => cached, auth: () => null,
    });

    const save = client.set({ collection: 'challenge_completion', id: 'auth' }, {}, false, { keepalive });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(token).toHaveBeenCalledTimes(1);
    await save;
    expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer fresh');
  });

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

  it('falls back when overlapping saves would exceed the shared keepalive budget', async () => {
    const completion = (id: string) => ({ collection: 'challenge_completion', id });
    const options = { keepalive: true };
    // The serialized JSON string is 40 KiB in UTF-8, but only 20 KiB + 1 code units.
    const value = 'é'.repeat(20 * 1024 - 1);
    let finishFirst: () => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => {
      finishFirst = () => resolve(new Response(null, { status: 204 }));
    }));

    const first = db().set(completion('first'), value, false, options);
    const second = db().set(completion('second'), value, false, options);
    await second;
    finishFirst();
    await first;
    await nextTask();
    await db().set(completion('third'), value, false, options);

    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, undefined, true]);
  });

  it('preserves the active keepalive save when the tab-close replacement does not fit', async () => {
    const client = db();
    const saves = new CompletionSaves<string>();
    const completion = { collection: 'challenge_completion', id: 'closing' };
    const value = 'x'.repeat(40 * 1024 - 2);
    let finishFirst: () => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => {
      finishFirst = () => resolve(new Response(null, { status: 204 }));
    }));

    const save = (value: string) => saves.start(completion.id, value, true, (mode, signal) => mode === 'replacement'
      ? client.trySetKeepalive(completion, value, signal)
      : client.set(completion, value, false, { keepalive: true, signal }));
    save(value);
    const first = saves.inflight(completion.id);
    const latest = `${value.slice(1)}y`;
    expect(save(latest)).toBe(false);
    expect(saves.inflight(completion.id)).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);

    finishFirst();
    await first;
    expect(save(latest)).toBe(true);
    await saves.inflight(completion.id);
    // The first request completed, but the browser can still charge it in this task.
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ keepalive: undefined, body: JSON.stringify(latest) });
  });

  it('keeps aborted bytes reserved past fetch rejection until the next task', async () => {
    const client = db();
    const firstController = new AbortController();
    const replacementSignal = new AbortController().signal;
    const completion = { collection: 'challenge_completion', id: 'closing' };
    const value = 'x'.repeat(40 * 1024 - 2);
    fetchMock.mockImplementationOnce((_, { signal }: RequestInit) => new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));

    const first = client.set(completion, value, false, { keepalive: true, signal: firstController.signal });
    firstController.abort();
    expect(client.trySetKeepalive(completion, value, replacementSignal)).toBeUndefined();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.trySetKeepalive(completion, value, replacementSignal)).toBeUndefined();
    await client.set(completion, value, false, { keepalive: true });
    expect(fetchMock.mock.calls[1][1].keepalive).toBeUndefined();

    await nextTask();
    const replacement = client.trySetKeepalive(completion, value, replacementSignal);
    expect(replacement).toBeDefined();
    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, undefined, true]);
    await replacement;
  });

  it('does not start a keepalive replacement without cached auth', () => {
    const token = jest.fn().mockResolvedValue('fresh');
    const client = new Db('http://example.test/api', {
      token, cachedToken: () => undefined, auth: () => null,
    });
    const completion = { collection: 'challenge_completion', id: 'closing' };
    expect(client.trySetKeepalive(completion, {}, new AbortController().signal)).toBeUndefined();
    expect(token).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('allows exactly 64 KiB in flight and still uses keepalive for a bodyless delete', async () => {
    const client = db();
    const completion = (id: string) => ({ collection: 'challenge_completion', id });
    const finishSaves: (() => void)[] = [];
    const pendingResponse = () => new Promise<Response>(resolve => {
      finishSaves.push(() => resolve(new Response(null, { status: 204 })));
    });
    fetchMock.mockImplementationOnce(pendingResponse).mockImplementationOnce(pendingResponse);

    const value = 'x'.repeat(KEEPALIVE_MAX_BYTES / 2 - 2);
    const options = { keepalive: true };
    const first = client.set(completion('first'), value, false, options);
    const second = client.set(completion('second'), value, false, options);
    await client.delete(completion('delete'));
    for (const finish of finishSaves) finish();
    await Promise.all([first, second]);

    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, true, true]);
  });

  it('releases the budget when a keepalive fetch rejects', async () => {
    const client = db();
    const completion = { collection: 'challenge_completion', id: 'retry' };
    const value = 'x'.repeat(KEEPALIVE_MAX_BYTES - 2);
    const options = { keepalive: true };
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(client.set(completion, value, false, options)).rejects.toThrow('Failed to fetch');
    await nextTask();
    await client.set(completion, value, false, options);
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
    expect(fetchMock.mock.calls[1][1].keepalive).toBe(true);
  });

  it('holds the budget until the error response body is read', async () => {
    const client = db();
    const completion = { collection: 'challenge_completion', id: 'error' };
    const value = 'x'.repeat(KEEPALIVE_MAX_BYTES - 2);
    const options = { keepalive: true };
    const response = new Response(null, { status: 500 });
    let startReading: () => void;
    let finishReading: (text: string) => void;
    const readingStarted = new Promise<void>(resolve => { startReading = resolve; });
    jest.spyOn(response, 'text').mockImplementation(() => new Promise<string>(resolve => {
      finishReading = resolve;
      startReading();
    }));
    fetchMock.mockResolvedValueOnce(response);

    const first = expect(client.set(completion, value, false, options)).rejects.toMatchObject({
      code: 500,
      message: 'save failed',
    });
    await readingStarted;
    await client.set(completion, value, false, options);
    finishReading('save failed');
    await first;
    await nextTask();
    await client.set(completion, value, false, options);

    expect(fetchMock.mock.calls.map(([, init]) => init.keepalive)).toEqual([true, undefined, true]);
  });

  it('does not start a fetch if the save was aborted while waiting for auth', async () => {
    const controller = new AbortController();
    const client = new Db('http://example.test/api', {
      token: async () => 'token', cachedToken: () => undefined, auth: () => null,
    });
    const save = client.set({ collection: 'challenge_completion', id: 'cancel' }, {}, false, {
      keepalive: true, signal: controller.signal,
    });
    controller.abort();

    await expect(save).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('passes the save abort signal to fetch', async () => {
    const controller = new AbortController();
    await db().set({ collection: 'challenge_completion', id: 'cancel' }, {}, false, { signal: controller.signal });
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
  });
});
