import { Auth, IdTokenResult, User } from 'firebase/auth';
import FirebaseTokenManager from '../../src/firebase/FirebaseTokenManager';

const HOUR_MS = 60 * 60_000;

function tokenResult(token: string, expiresIn = HOUR_MS, clockSkew = 0): IdTokenResult {
  const issuedAt = Date.now() - clockSkew;
  return {
    token,
    issuedAtTime: new Date(issuedAt).toUTCString(),
    expirationTime: new Date(issuedAt + expiresIn).toUTCString(),
  } as IdTokenResult;
}

function setup() {
  let tokenChanged: (user: User | null) => void;
  const auth = {
    currentUser: null as User | null,
    onIdTokenChanged: (listener: typeof tokenChanged) => {
      tokenChanged = listener;
    },
  };
  const manager = new FirebaseTokenManager(auth as Auth);

  return {
    auth,
    manager,
    changeUser: (user: User | null) => {
      auth.currentUser = user;
      tokenChanged(user);
    },
  };
}

describe('FirebaseTokenManager keepalive cache', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('refreshes a 40-minute-old restored token before caching it without forcing another refresh on notification', async () => {
    const { changeUser, manager } = setup();
    const now = Date.now();
    jest.setSystemTime(now - 40 * 60_000);
    const restoredToken = tokenResult('restored');
    jest.setSystemTime(now);

    let currentToken = restoredToken;
    const getIdTokenResult = jest.fn(async (forceRefresh: boolean) => {
      if (forceRefresh && currentToken === restoredToken) {
        currentToken = tokenResult('fresh');
        changeUser(user);
      }
      return currentToken;
    });
    const user = { getIdTokenResult } as unknown as User;
    changeUser(user);
    await jest.advanceTimersByTimeAsync(0);

    expect(manager.cachedToken()).toBe('fresh');
    expect(getIdTokenResult.mock.calls).toEqual([[true], [false]]);
  });

  it.each([-1, 0, 1])('refreshes the cached ID token before expiry when the local clock is offset by %i hour(s)', async clockOffset => {
    const { changeUser, manager } = setup();
    const clockSkew = clockOffset * HOUR_MS;
    const getIdTokenResult = jest.fn()
      .mockResolvedValueOnce(tokenResult('initial', HOUR_MS, clockSkew))
      .mockImplementationOnce(async () => tokenResult('refreshed', HOUR_MS, clockSkew));
    changeUser({ getIdTokenResult } as unknown as User);
    await jest.advanceTimersByTimeAsync(0);
    expect(manager.cachedToken()).toBe('initial');

    await jest.advanceTimersByTimeAsync(55 * 60_000);
    expect(getIdTokenResult.mock.calls).toEqual([[true], [true]]);
    await jest.advanceTimersByTimeAsync(6 * 60_000);
    expect(manager.cachedToken()).toBe('refreshed');
  });

  it.each([-1, 0, 1])('refreshes on demand near expiry when the local clock is offset by %i hour(s)', async clockOffset => {
    const { changeUser, manager } = setup();
    const now = Date.now();
    const getIdTokenResult = jest.fn().mockResolvedValue(tokenResult('initial', HOUR_MS, clockOffset * HOUR_MS));
    const getIdToken = jest.fn().mockResolvedValue('initial');
    changeUser({ getIdTokenResult, getIdToken } as unknown as User);
    await jest.advanceTimersByTimeAsync(0);

    await expect(manager.token()).resolves.toBe('initial');
    expect(getIdToken).toHaveBeenCalledWith(false);
    getIdToken.mockClear().mockResolvedValue('fresh');

    // Jump the clock without running the background refresh, as after a sleeping tab wakes.
    jest.setSystemTime(now + HOUR_MS - 60_000);
    expect(manager.cachedToken()).toBe('initial');
    jest.setSystemTime(now + HOUR_MS - 59_999);
    expect(manager.cachedToken()).toBeUndefined();
    expect(getIdTokenResult).toHaveBeenCalledTimes(1);
    expect(getIdToken).not.toHaveBeenCalled();

    await expect(manager.token()).resolves.toBe('fresh');
    expect(getIdToken).toHaveBeenCalledWith(true);
  });

  it('does not expose an expired token and retries failed background refreshes', async () => {
    const { changeUser, manager } = setup();
    const getIdTokenResult = jest.fn()
      .mockResolvedValueOnce(tokenResult('initial', 45_000))
      .mockRejectedValueOnce(new Error('Offline'))
      .mockImplementationOnce(async () => tokenResult('refreshed'));
    changeUser({ getIdTokenResult } as unknown as User);
    await jest.advanceTimersByTimeAsync(45_000);
    expect(manager.cachedToken()).toBeUndefined();

    await jest.advanceTimersByTimeAsync(15_000);
    expect(getIdTokenResult.mock.calls).toEqual([[true], [true], [true]]);
    expect(manager.cachedToken()).toBe('refreshed');
  });

  it('does not replace a newer token with an older result that arrives late', async () => {
    const { changeUser, manager } = setup();
    const olderToken = tokenResult('older');
    let resolveOlderToken: (result: IdTokenResult) => void;
    const getIdTokenResult = jest.fn()
      .mockImplementationOnce(() => new Promise<IdTokenResult>(resolve => { resolveOlderToken = resolve; }))
      .mockImplementationOnce(async () => tokenResult('newer'));
    const user = { getIdTokenResult } as unknown as User;
    changeUser(user);
    await jest.advanceTimersByTimeAsync(1000);
    changeUser(user);
    await jest.advanceTimersByTimeAsync(1000);
    expect(manager.cachedToken()).toBe('newer');

    resolveOlderToken(olderToken);
    await jest.advanceTimersByTimeAsync(0);
    expect(manager.cachedToken()).toBe('newer');
  });

  it('never exposes the previous user’s token across account changes', async () => {
    const { auth, changeUser, manager } = setup();
    const firstUser = { getIdTokenResult: jest.fn().mockResolvedValue(tokenResult('first')) };
    changeUser(firstUser as unknown as User);
    await jest.advanceTimersByTimeAsync(0);
    expect(manager.cachedToken()).toBe('first');

    let resolveToken: (result: IdTokenResult) => void;
    const secondUser = {
      getIdTokenResult: jest.fn(() => new Promise<IdTokenResult>(resolve => { resolveToken = resolve; })),
    };
    auth.currentUser = secondUser as unknown as User;
    // currentUser can change before Firebase calls its listener.
    expect(manager.cachedToken()).toBeUndefined();
    changeUser(auth.currentUser);
    changeUser(null);
    resolveToken(tokenResult('second'));
    await jest.advanceTimersByTimeAsync(HOUR_MS);

    expect(manager.cachedToken()).toBeUndefined();
    expect(firstUser.getIdTokenResult.mock.calls).toEqual([[true]]);
    expect(secondUser.getIdTokenResult.mock.calls).toEqual([[true]]);
  });
});
