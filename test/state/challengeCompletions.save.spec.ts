jest.mock('../../src/db', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
    trySetKeepalive: jest.fn(),
    delete: jest.fn(),
  },
}));

jest.mock('../../src/firebase/firebase', () => ({
  __esModule: true,
  auth: { currentUser: null },
  default: {},
}));

jest.mock('../../src/state', () => {
  const state = {
    challengeCompletions: {},
    limitedChallengeCompletions: {},
  };
  const store = {
    getState: () => state,
    dispatch(action: { type: string }) {
      store.onDispatch(action);
      return action;
    },
    onDispatch: (_action: { type: string }) => undefined,
    reset() {
      state.challengeCompletions = {};
      state.limitedChallengeCompletions = {};
    },
  };
  return { __esModule: true, default: store };
});

import db from '../../src/db';
import store from '../../src/state';
import Async from '../../src/state/State/Async';
import ChallengeCompletion from '../../src/state/State/ChallengeCompletion';
import {
  ChallengeCompletionsAction,
  challengeCompletionSaveInflight,
  reduceChallengeCompletions,
} from '../../src/state/reducer/challengeCompletions';
import LimitedChallengeCompletion from '../../src/state/State/LimitedChallengeCompletion';
import {
  LimitedChallengeCompletionsAction,
  limitedChallengeCompletionSaveInflight,
  reduceLimitedChallengeCompletions,
} from '../../src/state/reducer/limitedChallengeCompletions';

import { COMPLETION_WRITE_TIMEOUT_MS } from '../../src/state/reducer/completionSaves';
import AutosaveController from '../../src/util/autosave';
import { waitForCompletionSaves } from '../../src/util/challengeAutosave';

const getMock = jest.mocked(db.get);
const setMock = db.set as unknown as jest.Mock;
const trySetKeepaliveMock = jest.mocked(db.trySetKeepalive);

beforeEach(() => {
  trySetKeepaliveMock.mockReset();
  trySetKeepaliveMock.mockImplementation((selector, value, signal) => db.set(selector, value, false, { keepalive: true, signal }));
});

afterEach(() => { jest.useRealTimers(); });

const testStore = store as unknown as {
  getState: () => {
    challengeCompletions: Record<string, AsyncChallengeCompletionState>;
    limitedChallengeCompletions: Record<string, AsyncChallengeCompletionState>;
  };
  dispatch: (action: { type: string }) => void;
  onDispatch: (action: { type: string }) => void;
  reset: () => void;
};

type AsyncChallengeCompletionState = { type: number; value?: { code?: { c?: string } } };

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void } {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('challenge completion save', () => {
  const gates: Array<ReturnType<typeof deferred>> = [];

  beforeEach(() => {
    gates.length = 0;
    testStore.reset();
    testStore.onDispatch = action => {
      const state = testStore.getState();
      if (action.type.startsWith('challenge-completions/')) {
        state.challengeCompletions = reduceChallengeCompletions(
          state.challengeCompletions as never,
          action as never,
        ) as never;
      }
    };
    setMock.mockReset();
    setMock.mockImplementation(() => {
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    });
  });

  function seedChallenge(challengeId: string, code: string): void {
    testStore.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeId,
      challengeCompletion: Async.loaded({
        brief: {},
        value: {
          ...ChallengeCompletion.EMPTY,
          code: { ...ChallengeCompletion.EMPTY.code, c: code },
        },
      }),
    }));
    testStore.dispatch(ChallengeCompletionsAction.setCode({
      challengeId,
      language: 'c',
      code,
    }));
  }

  it('returns a promise for the in-flight save', async () => {
    const challengeId = 'save-promise-challenge';
    seedChallenge(challengeId, 'first');

    testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId }));
    const inflight = challengeCompletionSaveInflight(challengeId);
    expect(inflight).toEqual(expect.any(Promise));
    expect(setMock).toHaveBeenCalledTimes(1);

    gates[0].resolve();
    await inflight;
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });

  it('retries the newest edit after an autosave stalls', async () => {
    jest.useFakeTimers();
    const challengeId = 'save-timeout-challenge';
    seedChallenge(challengeId, 'before');
    const current = () => testStore.getState().challengeCompletions[challengeId];
    const idleMs = 1000;
    const retryMs = 5000;
    const autosave = new AutosaveController({
      idleMs,
      retryDelaysMs: [retryMs],
      isDirty: () => current().type === Async.Type.Saveable || current().type === Async.Type.SaveFailed,
      save: ({ keepalive }) => {
        testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId, keepalive }));
        return waitForCompletionSaves(() => challengeCompletionSaveInflight(challengeId));
      },
    });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(idleMs);
    const inflight = challengeCompletionSaveInflight(challengeId);
    const signal: AbortSignal = setMock.mock.calls[0][3].signal;
    testStore.dispatch(ChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'after' }));
    autosave.markDirty();

    await jest.advanceTimersByTimeAsync(COMPLETION_WRITE_TIMEOUT_MS - 1);
    expect(signal.aborted).toBe(false);
    expect(setMock).toHaveBeenCalledTimes(1);
    const timedOut = expect(inflight).rejects.toThrow('Challenge completion save timed out');
    await jest.advanceTimersByTimeAsync(1);
    await timedOut;
    expect(signal.aborted).toBe(true);
    expect(challengeCompletionSaveInflight(challengeId)).toBeUndefined();
    expect(current()).toMatchObject({ type: Async.Type.SaveFailed, value: { code: { c: 'after' } } });

    await jest.advanceTimersByTimeAsync(retryMs);
    expect(setMock.mock.calls.map(([, value]) => value.code.c)).toEqual(['before', 'after']);
    expect(setMock.mock.calls[1][3].keepalive).toBe(false);
    gates[1].resolve();
    await challengeCompletionSaveInflight(challengeId);
    // A late response from the old write cannot replace the confirmed state.
    gates[0].resolve();
    await jest.advanceTimersByTimeAsync(0);
    expect(current()).toMatchObject({ type: Async.Type.Loaded, value: { code: { c: 'after' } } });
    autosave.dispose();
  });

  it('replaces an unconfirmed save with keepalive even without newer edits', async () => {
    const challengeId = 'save-keepalive-challenge';
    seedChallenge(challengeId, 'first');

    testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId }));
    const normal = challengeCompletionSaveInflight(challengeId);
    const flush = ChallengeCompletionsAction.saveChallengeCompletion({ challengeId, keepalive: true });
    testStore.dispatch(flush);
    const keepalive = challengeCompletionSaveInflight(challengeId);
    testStore.dispatch(flush);
    expect(keepalive).not.toBe(normal);
    expect(challengeCompletionSaveInflight(challengeId)).toBe(keepalive);
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('first');
    expect(setMock.mock.calls[1][3].keepalive).toBe(true);

    gates[1].resolve();
    await nextTask();
    expect(challengeCompletionSaveInflight(challengeId)).toBe(keepalive);
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Saving);

    gates[0].resolve();
    await Promise.all([normal, keepalive]);
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });

  it('reconciles the newest value once after all superseded writes settle', async () => {
    const challengeId = 'save-overlapping-keepalives';
    seedChallenge(challengeId, 'first');
    const save = (keepalive: boolean) => {
      testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId, keepalive }));
      return challengeCompletionSaveInflight(challengeId);
    };
    const first = save(false);
    testStore.dispatch(ChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'second' }));
    const second = save(true);
    testStore.dispatch(ChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'third' }));
    const third = save(true);
    expect(setMock.mock.calls.map(([, value]) => value.code.c)).toEqual(['first', 'second', 'third']);

    gates[2].resolve();
    gates[1].resolve();
    await nextTask();
    expect(setMock).toHaveBeenCalledTimes(3);
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Saving);

    gates[0].resolve();
    await Promise.all([first, second]);
    await nextTask();
    expect(setMock.mock.calls.map(([, value]) => value.code.c)).toEqual(['first', 'second', 'third', 'third']);
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Saving);

    const error = new Error('reconciliation failed');
    gates[3].reject(error);
    await expect(third).rejects.toBe(error);
    expect(testStore.getState().challengeCompletions[challengeId]).toMatchObject({
      type: Async.Type.SaveFailed,
      value: { code: { c: 'third' } },
    });

    const retry = save(false);
    gates[4].resolve();
    await retry;
    expect(setMock.mock.calls[4][1].code.c).toBe('third');
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });

  it('flushes newer edits after the active keepalive completes if it cannot be replaced', async () => {
    const challengeId = 'save-deferred-keepalive';
    seedChallenge(challengeId, 'before');
    const current = () => testStore.getState().challengeCompletions[challengeId];
    const autosave = new AutosaveController({
      isDirty: () => current().type === Async.Type.Saveable || current().type === Async.Type.SaveFailed,
      save: ({ keepalive }) => {
        testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId, keepalive }));
        return challengeCompletionSaveInflight(challengeId) ?? Promise.resolve();
      },
    });
    const first = autosave.flush({ keepalive: true });
    const inflight = challengeCompletionSaveInflight(challengeId);
    testStore.dispatch(ChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'after' }));
    trySetKeepaliveMock.mockReturnValueOnce(undefined);
    const replacement = autosave.flush({ keepalive: true });

    expect(challengeCompletionSaveInflight(challengeId)).toBe(inflight);
    expect(setMock).toHaveBeenCalledTimes(1);

    expect(current().type).toBe(Async.Type.Saveable);

    gates[0].resolve();
    await inflight;
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('after');
    gates[1].resolve();
    await Promise.all([first, replacement]);
    expect(current().type).toBe(Async.Type.Loaded);
    autosave.dispose();
  });

  it('saves an edit made during an in-flight save afterwards', async () => {
    const challengeId = 'save-trailing-challenge';
    seedChallenge(challengeId, 'before');

    testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId }));
    const inflight = challengeCompletionSaveInflight(challengeId);
    expect(setMock).toHaveBeenCalledTimes(1);

    testStore.dispatch(ChallengeCompletionsAction.setCode({
      challengeId,
      language: 'c',
      code: 'after',
    }));
    testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId }));
    expect(setMock).toHaveBeenCalledTimes(1);

    gates[0].resolve();
    await inflight;

    const pending = testStore.getState().challengeCompletions[challengeId];
    expect(pending.type).toBe(Async.Type.Saveable);
    expect((Async.latestValue(pending as never) as ChallengeCompletion).code.c).toBe('after');

    testStore.dispatch(ChallengeCompletionsAction.saveChallengeCompletion({ challengeId }));
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('after');

    gates[1].resolve();
    await challengeCompletionSaveInflight(challengeId);
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });
});

describe('limited challenge completion save', () => {
  const gates: Array<ReturnType<typeof deferred>> = [];

  beforeEach(() => {
    gates.length = 0;
    getMock.mockReset();
    testStore.reset();
    testStore.onDispatch = action => {
      const state = testStore.getState();
      if (action.type.startsWith('limited-challenge-completions/')) {
        state.limitedChallengeCompletions = reduceLimitedChallengeCompletions(
          state.limitedChallengeCompletions as never,
          action as never,
        ) as never;
      }
    };
    setMock.mockReset();
    setMock.mockImplementation(() => {
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    });
  });

  function seedLimited(challengeId: string, code: string): void {
    testStore.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeId,
      challengeCompletion: Async.loaded({
        brief: {},
        value: {
          ...LimitedChallengeCompletion.EMPTY,
          code: { ...LimitedChallengeCompletion.EMPTY.code, c: code },
        },
      }),
    }));
    testStore.dispatch(LimitedChallengeCompletionsAction.setCode({
      challengeId,
      language: 'c',
      code,
    }));
  }

  it('returns a promise for the in-flight save', async () => {
    const challengeId = 'save-promise-limited';
    seedLimited(challengeId, 'first');

    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    const inflight = limitedChallengeCompletionSaveInflight(challengeId);
    expect(inflight).toEqual(expect.any(Promise));
    expect(setMock).toHaveBeenCalledTimes(1);

    gates[0].resolve();
    await inflight;
    expect(testStore.getState().limitedChallengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });

  it('keeps the saved code and best time when a challenge list requests a reload during the save', async () => {
    const challengeId = 'save-back-navigation-limited';
    seedLimited(challengeId, 'old code');
    const stale = testStore.getState().limitedChallengeCompletions[challengeId].value;
    getMock.mockResolvedValue(stale);

    testStore.dispatch(LimitedChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'new code' }));
    testStore.dispatch(LimitedChallengeCompletionsAction.recordBestCompletion({ challengeId, runtimeMs: 1234 }));
    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    const inflight = limitedChallengeCompletionSaveInflight(challengeId);
    const load = LimitedChallengeCompletionsAction.loadLimitedChallengeCompletion({ challengeId });
    testStore.dispatch(load);
    await Promise.resolve();

    const whileSaving = testStore.getState().limitedChallengeCompletions[challengeId];
    gates[0].resolve();
    await inflight;

    expect(getMock).not.toHaveBeenCalled();
    expect(whileSaving.type).toBe(Async.Type.Saving);
    const saved = testStore.getState().limitedChallengeCompletions[challengeId];
    expect(saved).toMatchObject({
      type: Async.Type.Loaded,
      brief: { bestRuntimeMs: 1234 },
      value: { code: { c: 'new code' }, bestRuntimeMs: 1234 },
    });
    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId, keepalive: true }));
    expect(setMock).toHaveBeenCalledTimes(1);

    getMock.mockResolvedValue(saved.value);
    testStore.dispatch(load);
    testStore.dispatch(load);
    await Promise.resolve();
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(testStore.getState().limitedChallengeCompletions[challengeId].value).toBe(saved.value);
  });

  it('preserves local edits when the challenge list requests a reload before a failed save is retried', async () => {
    const challengeId = 'save-retry-back-navigation-limited';
    seedLimited(challengeId, 'old code');
    const current = () => testStore.getState().limitedChallengeCompletions[challengeId];
    getMock.mockResolvedValue(current().value);

    testStore.dispatch(LimitedChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'new code' }));
    const save = LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId });
    testStore.dispatch(save);
    const inflight = limitedChallengeCompletionSaveInflight(challengeId);
    const error = new Error('save failed');
    gates[0].reject(error);
    await expect(inflight).rejects.toBe(error);

    expect(limitedChallengeCompletionSaveInflight(challengeId)).toBeUndefined();
    const failed = current();
    expect(failed).toMatchObject({ type: Async.Type.SaveFailed, value: { code: { c: 'new code' } } });

    testStore.dispatch(LimitedChallengeCompletionsAction.loadLimitedChallengeCompletion({ challengeId }));
    await Promise.resolve();
    expect(getMock).not.toHaveBeenCalled();
    expect(current()).toBe(failed);

    testStore.dispatch(save);
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('new code');
    gates[1].resolve();
    await limitedChallengeCompletionSaveInflight(challengeId);
    expect(current()).toMatchObject({ type: Async.Type.Loaded, value: { code: { c: 'new code' } } });
  });

  it.each(['success', 'failure'])('does not overwrite a replacement entry on save %s', async outcome => {
    const challengeId = `save-replaced-entry-limited-${outcome}`;
    seedLimited(challengeId, 'local code');
    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    const inflight = limitedChallengeCompletionSaveInflight(challengeId);
    const reloaded = Async.loaded({
      value: { ...LimitedChallengeCompletion.EMPTY, code: { c: 'reloaded code' } },
    });
    testStore.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeId,
      challengeCompletion: reloaded,
    }));

    if (outcome === 'success') {
      gates[0].resolve();
      await inflight;
    } else {
      const error = new Error('save failed');
      gates[0].reject(error);
      await expect(inflight).rejects.toBe(error);
    }
    expect(testStore.getState().limitedChallengeCompletions[challengeId]).toBe(reloaded);
  });

  it('sends the newest edit immediately and repairs an older write that commits later', async () => {
    const challengeId = 'save-keepalive-limited';
    seedLimited(challengeId, 'before');

    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    const normal = limitedChallengeCompletionSaveInflight(challengeId);
    testStore.dispatch(LimitedChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'after' }));
    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId, keepalive: true }));
    const keepalive = limitedChallengeCompletionSaveInflight(challengeId);
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('after');
    expect(setMock.mock.calls[1][3].keepalive).toBe(true);
    expect(trySetKeepaliveMock).toHaveBeenCalledWith(
      setMock.mock.calls[1][0], expect.objectContaining({ displayName: 'Anonymous' }), expect.any(AbortSignal),
    );

    let persistedCode: string;
    const commit = (index: number) => {
      persistedCode = setMock.mock.calls[index][1].code.c;
      gates[index].resolve();
    };
    const current = () => testStore.getState().limitedChallengeCompletions[challengeId];

    commit(1);
    await nextTask();
    expect(current()).toMatchObject({ type: Async.Type.Saving, value: { code: { c: 'after' } } });
    expect(setMock).toHaveBeenCalledTimes(2);

    commit(0);
    await normal;
    await nextTask();
    expect(persistedCode).toBe('before');
    expect(current().type).toBe(Async.Type.Saving);
    expect(setMock).toHaveBeenCalledTimes(3);

    commit(2);
    await keepalive;
    expect(persistedCode).toBe('after');
    expect(current()).toMatchObject({ type: Async.Type.Loaded, value: { code: { c: 'after' } } });
    expect(limitedChallengeCompletionSaveInflight(challengeId)).toBeUndefined();
  });

  it.each(['replacement', 'reconcile'])('bounds a stalled keepalive %s after the original times out', async mode => {
    jest.useFakeTimers();
    const challengeId = 'save-keepalive-timeout-limited';
    seedLimited(challengeId, 'before');
    const save = (keepalive: boolean) => {
      testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId, keepalive }));
      return limitedChallengeCompletionSaveInflight(challengeId);
    };
    const original = save(false);
    await jest.advanceTimersByTimeAsync(1000);
    testStore.dispatch(LimitedChallengeCompletionsAction.setCode({ challengeId, language: 'c', code: 'after' }));
    const keepalive = save(true);
    expect(setMock.mock.calls.map(([, value]) => value.code.c)).toEqual(['before', 'after']);
    if (mode === 'reconcile') gates[1].resolve();

    await jest.advanceTimersByTimeAsync(COMPLETION_WRITE_TIMEOUT_MS - 1000);
    await expect(original).rejects.toThrow('Challenge completion save timed out');
    expect(setMock.mock.calls[0][3].signal.aborted).toBe(true);
    expect(limitedChallengeCompletionSaveInflight(challengeId)).toBe(keepalive);
    const reconciling = mode === 'reconcile';
    expect(setMock.mock.calls.map(([, value]) => value.code.c)).toEqual(reconciling
      ? ['before', 'after', 'after']
      : ['before', 'after']);
    const signal: AbortSignal = setMock.mock.calls[reconciling ? 2 : 1][3].signal;
    expect(signal.aborted).toBe(false);

    const timedOut = expect(keepalive).rejects.toThrow('Challenge completion save timed out');
    await jest.advanceTimersByTimeAsync(reconciling ? COMPLETION_WRITE_TIMEOUT_MS : 1000);
    await timedOut;
    expect(signal.aborted).toBe(true);
    expect(limitedChallengeCompletionSaveInflight(challengeId)).toBeUndefined();
    expect(testStore.getState().limitedChallengeCompletions[challengeId]).toMatchObject({
      type: Async.Type.SaveFailed,
      value: { code: { c: 'after' } },
    });
  });

  it('saves an edit made during a save even if the challenge list requests a reload', async () => {
    const challengeId = 'save-trailing-limited';
    seedLimited(challengeId, 'before');

    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    const inflight = limitedChallengeCompletionSaveInflight(challengeId);
    expect(setMock).toHaveBeenCalledTimes(1);

    testStore.dispatch(LimitedChallengeCompletionsAction.setCode({
      challengeId,
      language: 'c',
      code: 'after',
    }));
    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    expect(setMock).toHaveBeenCalledTimes(1);

    gates[0].resolve();
    await inflight;

    const pending = testStore.getState().limitedChallengeCompletions[challengeId];
    expect(pending.type).toBe(Async.Type.Saveable);
    expect((Async.latestValue(pending as never) as LimitedChallengeCompletion).code.c).toBe('after');

    getMock.mockResolvedValue(setMock.mock.calls[0][1]);
    testStore.dispatch(LimitedChallengeCompletionsAction.loadLimitedChallengeCompletion({ challengeId }));
    await Promise.resolve();
    expect(getMock).not.toHaveBeenCalled();
    expect(testStore.getState().limitedChallengeCompletions[challengeId]).toBe(pending);

    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('after');

    gates[1].resolve();
    await limitedChallengeCompletionSaveInflight(challengeId);
    expect(testStore.getState().limitedChallengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });
});
