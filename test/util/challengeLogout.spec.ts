import { signOutOfApp } from '../../src/firebase/modules/auth';
import ChallengeAutosave from '../../src/util/challengeAutosave';
import { createChallengeLogout } from '../../src/util/challengeLogout';

jest.mock('../../src/firebase/modules/auth', () => ({ signOutOfApp: jest.fn() }));

const signOut = jest.mocked(signOutOfApp);

describe('challenge logout', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    signOut.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('waits for a prompt flush, then signs out before navigating', async () => {
    let confirmSave!: () => void;
    let confirmSignOut!: () => void;
    const flush = jest.fn(() => new Promise<void>(resolve => { confirmSave = resolve; }));
    signOut.mockImplementationOnce(() => new Promise<void>(resolve => { confirmSignOut = resolve; }));
    const goToLogin = jest.fn();
    const logout = createChallengeLogout(flush, goToLogin);

    const done = logout();
    await jest.advanceTimersByTimeAsync(1000);
    expect(signOut).not.toHaveBeenCalled();

    confirmSave();
    await jest.advanceTimersByTimeAsync(0);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(goToLogin).not.toHaveBeenCalled();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    confirmSignOut();
    await done;
    expect(goToLogin).toHaveBeenCalledTimes(1);
  });

  it('waits for edits made during a trailing save before signing out', async () => {
    let value = 1;
    let savedValue = 0;
    let confirmSave!: () => void;
    const save = jest.fn(() => {
      const sentValue = value;
      return new Promise<void>(resolve => {
        confirmSave = () => {
          savedValue = sentValue;
          resolve();
        };
      });
    });
    const autosave = new ChallengeAutosave('A', {
      isDirty: () => value !== savedValue,
      snapshot: jest.fn(),
      save,
    });
    const logout = createChallengeLogout(options => autosave.flushAll(options), jest.fn());

    autosave.markDirty();
    const first = autosave.flush();
    value = 2;
    autosave.markDirty();
    confirmSave();
    await jest.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);

    value = 3;
    autosave.markDirty();
    const done = logout();
    confirmSave();
    await jest.advanceTimersByTimeAsync(0);
    expect(savedValue).toBe(2);
    expect(signOut).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(3);

    confirmSave();
    await Promise.all([first, done]);
    expect(savedValue).toBe(3);
    expect(signOut).toHaveBeenCalledTimes(1);
    autosave.dispose();
  });

  it('retries a failed save from an earlier challenge and waits for it before signing out', async () => {
    const dirty = new Set(['A', 'B']);
    let confirmRetry!: () => void;
    const save = jest.fn(async (id: string) => { dirty.delete(id); })
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(id => new Promise<void>(resolve => {
        confirmRetry = () => {
          dirty.delete(id);
          resolve();
        };
      }));
    const snapshot = jest.fn();
    const autosave = new ChallengeAutosave('A', { isDirty: id => dirty.has(id), snapshot, save });
    const logout = createChallengeLogout(options => autosave.flushAll(options), jest.fn());

    autosave.markDirty();
    autosave.switchChallenge('B');
    await jest.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([['A', false]]);

    const done = logout();
    await jest.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([['A', false], ['A', false], ['B', false]]);
    expect(snapshot.mock.calls).toEqual([['A'], ['B']]);
    expect(signOut).not.toHaveBeenCalled();

    confirmRetry();
    await done;
    expect(dirty.size).toBe(0);
    expect(signOut).toHaveBeenCalledTimes(1);
    autosave.dispose();
  });

  it('flushes detached challenges at logout and stops retries after sign-out at the deadline', async () => {
    const rejectSaves: Array<(error: Error) => void> = [];
    const save = jest.fn((id: string, keepalive: boolean) => {
      if (id === 'B' && !keepalive) return Promise.reject(new Error('offline'));
      return new Promise<void>((_, reject) => { rejectSaves.push(reject); });
    });
    const original = new ChallengeAutosave('A', { isDirty: () => true, snapshot: jest.fn(), save });
    original.dispose();
    const autosave = new ChallengeAutosave('B', { kind: 'limited', isDirty: () => true, snapshot: jest.fn(), save });
    const flush = jest.spyOn(autosave, 'flushAll');
    const goToLogin = jest.fn();
    const logout = createChallengeLogout(options => autosave.flushAll(options), goToLogin);

    const done = logout();
    await jest.advanceTimersByTimeAsync(2999);
    void logout();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(save.mock.calls).toEqual([['A', false], ['B', false]]);
    expect(signOut).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([['A', false], ['B', false], ['A', true], ['B', true]]);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(save.mock.invocationCallOrder[3]).toBeLessThan(signOut.mock.invocationCallOrder[0]);
    expect(goToLogin).toHaveBeenCalledTimes(1);
    await done;

    autosave.dispose();
    rejectSaves.forEach(reject => reject(new Error('late network failure')));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(4);
    expect(jest.getTimerCount()).toBe(0);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('signs out immediately if the flush fails', async () => {
    const flush = jest.fn().mockRejectedValue(new Error('offline'));
    const goToLogin = jest.fn();

    await createChallengeLogout(flush, goToLogin)();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(goToLogin).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('allows another attempt if sign-out fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    signOut.mockRejectedValueOnce(new Error('sign-out failed'));
    const flush = jest.fn().mockResolvedValue(undefined);
    const goToLogin = jest.fn();
    const logout = createChallengeLogout(flush, goToLogin);

    await logout();
    expect(goToLogin).not.toHaveBeenCalled();
    await logout();
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(goToLogin).toHaveBeenCalledTimes(1);
  });
});
