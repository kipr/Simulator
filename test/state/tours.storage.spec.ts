jest.mock('../../src/db', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    set: jest.fn(),
    delete: jest.fn(),
  },
}));

import db from '../../src/db';
import TourDoc from '../../src/tours/Tours';
import type { State as ReduxState } from '../../src/state';
import {
  completeTour,
  fetchTourIfNeeded,
  finishedTourStorageKey,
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

  beforeEach(() => {
    storage.clear();
    (global as unknown as { localStorage: MemoryStorage }).localStorage = storage;
    getMock.mockReset();
    setMock.mockReset();
    setMock.mockResolvedValue(undefined);
  });

  it('skips the read when a finished tour is already stored', async () => {
    const uid = 'student-1';
    const tourId = 'stored-finished-tour';
    const version = TourDoc.DEFAULT.version ?? 1;
    storage.setItem(
      finishedTourStorageKey(uid, tourId, version),
      JSON.stringify({ completed: true, step: 4, version }),
    );

    const actions: ToursAction[] = [];
    const tour = await fetchTourIfNeeded(uid, tourId, action => {
      actions.push(action as ToursAction);
      return action;
    }, emptyState());

    expect(getMock).not.toHaveBeenCalled();
    expect(tour.completed).toBe(true);
    expect(tour.step).toBe(4);
    expect(actions.map(action => action.type)).toEqual(['tours/TOUR_LOADED']);
  });

  it('clears the stored tour when it is retaken', async () => {
    const uid = 'student-2';
    const tourId = 'retake-tour';
    const stored = { ...TourDoc.DEFAULT, completed: true, step: 3 };

    await completeTour(stored, uid, tourId, () => undefined);
    const key = finishedTourStorageKey(uid, tourId, TourDoc.DEFAULT.version ?? 1);
    expect(storage.getItem(key)).toEqual(expect.any(String));
    expect(JSON.parse(storage.getItem(key) as string).completed).toBe(true);

    await retakeTour(stored, uid, tourId, () => undefined);
    expect(storage.getItem(key)).toBeNull();
  });

  it('ignores a stored tour from another version and fetches', async () => {
    const uid = 'student-3';
    const tourId = 'version-bump-tour';
    const current = TourDoc.DEFAULT.version ?? 1;
    storage.setItem(
      finishedTourStorageKey(uid, tourId, current + 1),
      JSON.stringify({ completed: true, dismissed: true, version: current + 1 }),
    );
    getMock.mockResolvedValue({ completed: false, step: 2, version: current });

    const tour = await fetchTourIfNeeded(uid, tourId, () => undefined, emptyState());

    expect(getMock).toHaveBeenCalledTimes(1);
    expect(tour.completed).toBe(false);
    expect(tour.step).toBe(2);
    expect(storage.getItem(finishedTourStorageKey(uid, tourId, current))).toBeNull();
  });
});
