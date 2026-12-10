jest.mock('../../src/db', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  },
}));

import db from '../../src/db';
import DbError from '../../src/db/Error';
import Selector from '../../src/db/Selector';
import TourDoc from '../../src/tours/Tours';
import type { State as ReduxState } from '../../src/state';
import {
  completeTour,
  fetchTourIfNeeded,
  finishedTourStorageKey,
  reduceTours,
  retakeTour,
  ToursAction,
} from '../../src/state/reducer/tours';

const getMock = db.get as unknown as jest.Mock;
const setMock = db.set as unknown as jest.Mock;

class MemoryStorage {
  private readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
}

function emptyState(): ReduxState {
  return {
    tours: { byId: {}, loaded: {}, loading: {}, error: {} },
  } as ReduxState;
}

describe('finished tour storage', () => {
  const storage = new MemoryStorage();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    storage.clear();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    getMock.mockReset();
    setMock.mockReset();
    setMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const uid = 'student-1';
  const tourId = 'stored-finished-tour';
  const version = TourDoc.DEFAULT.version ?? 1;
  const key = finishedTourStorageKey(uid, tourId, version);
  const finished = { ...TourDoc.DEFAULT, completed: true, step: 4 };
  const retaken = { ...TourDoc.DEFAULT, step: 2 };

  it('uses server progress and clears a finished cache entry after a retake on another device', async () => {
    storage.setItem(key, JSON.stringify(finished));
    getMock.mockResolvedValue(retaken);
    const dispatch = jest.fn();

    await expect(fetchTourIfNeeded(uid, tourId, dispatch, emptyState())).resolves.toEqual(retaken);

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenCalledWith(Selector.userTour(tourId));
    expect(dispatch).toHaveBeenLastCalledWith(ToursAction.tourLoaded({ tourId, tour: retaken }));
    expect(storage.getItem(key)).toBeNull();
  });

  it.each(['empty document', 'not found'])('clears a stale dismissal when the server returns %s', async (response) => {
    storage.setItem(key, JSON.stringify({ ...finished, dismissed: true }));
    if (response === 'empty document') getMock.mockResolvedValue({});
    else getMock.mockRejectedValue({ type: 'db-error', code: DbError.CODE_NOT_FOUND });
    const dispatch = jest.fn();

    await expect(fetchTourIfNeeded(uid, tourId, dispatch, emptyState())).resolves.toEqual(TourDoc.DEFAULT);

    expect(dispatch).toHaveBeenLastCalledWith(ToursAction.tourLoaded({ tourId, tour: TourDoc.DEFAULT }));
    expect(storage.getItem(key)).toBeNull();
  });

  it('refreshes a finished entry when the server still reports it as finished', async () => {
    storage.setItem(key, JSON.stringify(finished));
    const updated = { ...finished, step: 6 };
    getMock.mockResolvedValue(updated);

    await expect(fetchTourIfNeeded(uid, tourId, jest.fn(), emptyState())).resolves.toEqual(updated);
    expect(JSON.parse(storage.getItem(key) as string)).toEqual(updated);
  });

  it('uses the cached tour if the server is unavailable and retries on the next visit', async () => {
    storage.setItem(key, JSON.stringify(finished));
    getMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(retaken);
    let state = emptyState();
    const dispatch = <T extends ToursAction>(action: T): T => {
      state = { ...state, tours: reduceTours(state.tours, action) };
      return action;
    };

    await expect(fetchTourIfNeeded(uid, tourId, dispatch, state)).resolves.toEqual(finished);
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(state.tours.loaded[tourId]).toBe(true);
    expect(state.tours.loading[tourId]).toBe(false);

    await expect(fetchTourIfNeeded(uid, tourId, dispatch, state)).resolves.toEqual(retaken);
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(state.tours.byId[tourId]).toEqual(retaken);
    expect(storage.getItem(key)).toBeNull();
  });

  it('reuses loaded unfinished tours and avoids duplicate reads while loading', async () => {
    const state = emptyState();
    state.tours = reduceTours(state.tours, ToursAction.tourLoaded({ tourId, tour: retaken }));
    const dispatch = jest.fn();

    await expect(fetchTourIfNeeded(uid, tourId, dispatch, state)).resolves.toEqual(retaken);
    state.tours = reduceTours(state.tours, ToursAction.tourLoaded({ tourId, tour: finished }));
    state.tours = reduceTours(state.tours, ToursAction.tourLoading({ tourId }));
    await expect(fetchTourIfNeeded(uid, tourId, dispatch, state)).resolves.toEqual(finished);

    expect(dispatch).not.toHaveBeenCalled();
    expect(getMock).not.toHaveBeenCalled();
  });

  it('clears the stored tour when it is retaken', async () => {
    const uid = 'student-2';
    const tourId = 'retake-tour';
    const stored = { ...TourDoc.DEFAULT, completed: true, dismissed: true, step: 3 };

    await completeTour(stored, uid, tourId, () => undefined);
    const key = finishedTourStorageKey(uid, tourId, TourDoc.DEFAULT.version ?? 1);
    expect(storage.getItem(key)).toEqual(expect.any(String));
    expect(JSON.parse(storage.getItem(key) as string).completed).toBe(true);

    await retakeTour(stored, uid, tourId, () => undefined);
    expect(setMock).toHaveBeenLastCalledWith(Selector.userTour(tourId), expect.objectContaining({
      completed: false,
      dismissed: false,
      step: 0,
    }), true);
    expect(storage.getItem(key)).toBeNull();
  });

  it.each(['localStorage access', 'removeItem'])('uses server progress when %s throws', async (operation) => {
    const denyStorage = () => { throw new DOMException('Storage is blocked', 'SecurityError'); };
    if (operation === 'localStorage access') {
      Object.defineProperty(globalThis, 'localStorage', { get: denyStorage });
    } else {
      jest.spyOn(storage, 'removeItem').mockImplementationOnce(denyStorage);
    }
    getMock.mockResolvedValue({ completed: false, step: 2 });
    const dispatch = jest.fn();

    await expect(fetchTourIfNeeded('student-1', 'blocked-storage', dispatch, emptyState()))
      .resolves.toMatchObject({ completed: false, step: 2 });
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['tours/TOUR_LOADING', 'tours/TOUR_LOADED']);
  });

  describe('when storage is full', () => {
    beforeEach(() => {
      jest.spyOn(storage, 'setItem').mockImplementationOnce(() => {
        throw new DOMException('Storage is full', 'QuotaExceededError');
      });
    });

    it('returns a finished tour fetched from the server without dispatching an error', async () => {
      getMock.mockResolvedValue({ completed: true, step: 3 });
      const dispatch = jest.fn();

      await expect(fetchTourIfNeeded('student-1', 'finished-tour', dispatch, emptyState()))
        .resolves.toMatchObject({ completed: true, step: 3 });
      expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['tours/TOUR_LOADING', 'tours/TOUR_LOADED']);
    });

    it('completes a tour successfully', async () => {
      const dispatch = jest.fn();

      await expect(completeTour(TourDoc.DEFAULT, 'student-1', 'finished-tour', dispatch)).resolves.toBeUndefined();
      expect(setMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ completed: true }), true);
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
        type: 'tours/TOUR_PATCH',
        patch: expect.objectContaining({ completed: true }),
      }));
    });
  });

  it('retakes a tour successfully when removeItem throws', async () => {
    jest.spyOn(storage, 'removeItem').mockImplementationOnce(() => {
      throw new DOMException('Storage is blocked', 'SecurityError');
    });
    const stored = { ...TourDoc.DEFAULT, completed: true, step: 3 };
    const dispatch = jest.fn();

    await expect(retakeTour(stored, 'student-1', 'retake-tour', dispatch)).resolves.toBeUndefined();
    expect(setMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ completed: false, step: 0 }), true);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'tours/TOUR_PATCH',
      patch: expect.objectContaining({ completed: false, step: 0 }),
    }));
  });

  it.each(['another version', 'blocked storage'])('reports a read error without a usable cache: %s', async (scenario) => {
    if (scenario === 'another version') {
      storage.setItem(finishedTourStorageKey(uid, tourId, version + 1), JSON.stringify({ ...finished, version: version + 1 }));
    } else {
      jest.spyOn(storage, 'getItem').mockImplementationOnce(() => {
        throw new DOMException('Storage is blocked', 'SecurityError');
      });
    }
    const error = new TypeError('Failed to fetch');
    getMock.mockRejectedValue(error);
    const dispatch = jest.fn();

    await expect(fetchTourIfNeeded(uid, tourId, dispatch, emptyState())).rejects.toBe(error);
    expect(dispatch).toHaveBeenLastCalledWith(ToursAction.tourError({ tourId, error: String(error) }));
  });
});
