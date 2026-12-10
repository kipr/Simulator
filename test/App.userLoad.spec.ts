jest.mock('../src/db', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  },
}));

jest.mock('../src/state', () => {
  const state = {
    users: { me: undefined as string | undefined, users: {} as Record<string, unknown> },
  };
  const store = {
    getState: () => state,
    dispatch(action: { type: string }) {
      store.onDispatch(action);
      return action;
    },
    onDispatch: (_action: { type: string }) => undefined,
    reset() {
      state.users = { me: undefined, users: {} };
    },
  };
  return { __esModule: true, default: store };
});

import db from '../src/db';
import store from '../src/state';
import Async from '../src/state/State/Async';
import User from '../src/state/State/User';
import LegalAcceptance from '../src/consent/LegalAcceptance';
import {
  UsersAction,
  applyLoadedUserConsent,
  reduceUsers,
  userLoadInflight,
} from '../src/state/reducer/users';

const getMock = db.get as unknown as jest.Mock;

const testStore = store as unknown as {
  getState: () => { users: { users: Record<string, { type: number; value?: User }> } };
  dispatch: (action: { type: string }) => void;
  onDispatch: (action: { type: string }) => void;
  reset: () => void;
};

function signIn(uid: string): Promise<void> {
  testStore.dispatch(UsersAction.loadOrEmptyUser({ userId: uid }));
  testStore.dispatch(UsersAction.loadOrEmptyUser({ userId: uid }));
  const pending = userLoadInflight(uid);
  if (!pending) throw new Error('user load did not start');
  return pending.then(result => {
    applyLoadedUserConsent(result, {
      onValid: () => { effects.valid = true; },
      onNeedsLogin: () => { effects.login = true; },
      onError: () => { effects.error = true; },
    });
  });
}

const effects = { valid: false, login: false, error: false };

describe('App user load', () => {
  beforeEach(() => {
    effects.valid = false;
    effects.login = false;
    effects.error = false;
    testStore.reset();
    testStore.onDispatch = action => {
      if (!action.type.startsWith('users/')) return;
      const state = testStore.getState();
      state.users = reduceUsers(state.users as never, action as never) as never;
    };
    getMock.mockReset();
  });

  it('reads the user once and treats valid consent as signed in', async () => {
    const uid = 'user-valid';
    getMock.mockResolvedValue({
      name: 'Ada',
      legalAcceptance: { state: LegalAcceptance.State.ObtainedUserConsent, version: 1 },
    });

    await signIn(uid);

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(effects).toEqual({ valid: true, login: false, error: false });
    const stored = testStore.getState().users.users[uid];
    expect(stored.type).toBe(Async.Type.Loaded);
    expect((Async.latestValue(stored as never) as User).name).toBe('Ada');
  });

  it('sends a user with no consent document fields to login', async () => {
    const uid = 'user-missing-consent';
    getMock.mockResolvedValue({ name: 'No Consent' });

    await signIn(uid);

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(effects).toEqual({ valid: false, login: true, error: false });
    expect(testStore.getState().users.users[uid].type).toBe(Async.Type.Loaded);
  });

  it('sends a missing user to login and stores the default user', async () => {
    const uid = 'user-missing';
    getMock.mockRejectedValue({ type: 'db-error', code: 404, message: 'not found' });

    await signIn(uid);

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(effects).toEqual({ valid: false, login: true, error: true });
    const stored = testStore.getState().users.users[uid];
    expect(stored.type).toBe(Async.Type.Saveable);
    expect(Async.latestValue(stored as never)).toEqual(User.DEFAULT);
  });

  it('logs other read errors and leaves the user unloaded', async () => {
    const uid = 'user-error';
    getMock.mockRejectedValue({ type: 'db-error', code: 500, message: 'unavailable' });

    await signIn(uid);

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(effects).toEqual({ valid: false, login: false, error: true });
    expect(testStore.getState().users.users[uid].type).toBe(Async.Type.LoadFailed);
  });
});
