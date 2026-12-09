jest.mock('../../src/db', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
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

const setMock = db.set as unknown as jest.Mock;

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
    expect(setMock.mock.calls[0][3].signal.aborted).toBe(true);
    expect(setMock.mock.calls[1][1].code.c).toBe('first');
    expect(setMock.mock.calls[1][3].keepalive).toBe(true);

    const aborted = new Error('normal fetch aborted');
    gates[0].reject(aborted);
    await expect(normal).rejects.toBe(aborted);
    expect(challengeCompletionSaveInflight(challengeId)).toBe(keepalive);
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Saving);

    gates[1].resolve();
    await keepalive;
    expect(testStore.getState().challengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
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

  it('sends the newest edit immediately and ignores a late response from the replaced save', async () => {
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

    gates[1].resolve();
    await keepalive;
    const confirmed = testStore.getState().limitedChallengeCompletions[challengeId];
    expect(confirmed.type).toBe(Async.Type.Loaded);
    expect(confirmed.value?.code?.c).toBe('after');

    gates[0].resolve();
    await expect(normal).rejects.toThrow('Save was superseded');
    expect(testStore.getState().limitedChallengeCompletions[challengeId]).toBe(confirmed);
    expect(limitedChallengeCompletionSaveInflight(challengeId)).toBeUndefined();
  });

  it('saves an edit made during an in-flight save afterwards', async () => {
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

    testStore.dispatch(LimitedChallengeCompletionsAction.saveLimitedChallengeCompletion({ challengeId }));
    expect(setMock).toHaveBeenCalledTimes(2);
    expect(setMock.mock.calls[1][1].code.c).toBe('after');

    gates[1].resolve();
    await limitedChallengeCompletionSaveInflight(challengeId);
    expect(testStore.getState().limitedChallengeCompletions[challengeId].type).toBe(Async.Type.Loaded);
  });
});
