import TourDoc from '../../tours/Tours';
import construct from '../../util/redux/construct';
import Selector from '../../db/Selector';
import db from '../../db';
import DbError from '../../db/Error';
// import store from '..';
import { Dispatch } from 'redux';
import type { State as ReduxState } from '../index';

export namespace ToursAction {

  export interface TourLoading {
    type: 'tours/TOUR_LOADING';
    tourId: string;
  }

  export const tourLoading = construct<TourLoading>('tours/TOUR_LOADING');

  export interface TourLoaded {
    type: 'tours/TOUR_LOADED';
    tourId: string;
    tour: TourDoc;
  }

  export const tourLoaded = construct<TourLoaded>('tours/TOUR_LOADED');

  export interface TourError {
    type: 'tours/TOUR_ERROR';
    tourId: string;
    error: string;
  }

  export const tourError = construct<TourError>('tours/TOUR_ERROR');

  export interface TourPatch {
    type: 'tours/TOUR_PATCH';
    tourId: string;
    patch: Partial<TourDoc>;
  }

  export const tourPatch = construct<TourPatch>('tours/TOUR_PATCH');
}

export type ToursAction =
  ToursAction.TourLoading
  | ToursAction.TourLoaded
  | ToursAction.TourError
  | ToursAction.TourPatch;

/** `tour:<uid>:<tourId>:v<version>`. A version bump ignores older entries. */
export function finishedTourStorageKey(uid: string, tourId: string, version: number): string {
  return `tour:${uid}:${tourId}:v${version}`;
}

function clientTourVersion(): number {
  return TourDoc.DEFAULT.version ?? 1;
}

function browserStorage(): Storage | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  return localStorage;
}

function isFinishedTour(tour?: Partial<TourDoc>): boolean {
  return !!(tour?.completed || tour?.dismissed);
}

function readFinishedTour(uid: string, tourId: string): TourDoc | undefined {
  try {
    const storage = browserStorage();
    if (!storage) return undefined;
    const version = clientTourVersion();
    const raw = storage.getItem(finishedTourStorageKey(uid, tourId, version));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<TourDoc>;
    if (parsed.version !== undefined && parsed.version !== version) return undefined;
    const tour = TourDoc.withDefaults(parsed);
    return isFinishedTour(tour) ? tour : undefined;
  } catch {
    return undefined;
  }
}

function writeFinishedTour(uid: string, tourId: string, tour: Partial<TourDoc>): void {
  try {
    const storage = browserStorage();
    if (!storage) return;
    const version = clientTourVersion();
    const key = finishedTourStorageKey(uid, tourId, version);
    if (!isFinishedTour(tour)) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify({ ...tour, version }));
  } catch {
    // The cache is best-effort; a storage failure must not mask a successful server operation.
  }
}


export async function fetchTourIfNeeded(
  uid: string,
  tourId: string,
  dispatch: Dispatch<ToursAction>,
  state: ReduxState
): Promise<TourDoc> {
  const current = state.tours.byId[tourId];
  // Recheck finished tours on the next visit: another device may have reset them.
  if (state.tours.loading[tourId] || (state.tours.loaded[tourId] && !isFinishedTour(current))) {
    return current ?? TourDoc.DEFAULT;
  }

  dispatch(ToursAction.tourLoading({ tourId }));

  let tour: TourDoc;
  try {
    const raw = await db.get<TourDoc>(Selector.userTour(tourId));
    tour = TourDoc.withDefaults(raw);
  } catch (error) {
    if (DbError.is(error) && error.code === DbError.CODE_NOT_FOUND) {
      tour = TourDoc.DEFAULT;
    } else {
      const remembered = readFinishedTour(uid, tourId);
      if (remembered) {
        dispatch(ToursAction.tourLoaded({ tourId, tour: remembered }));
        return remembered;
      }

      dispatch(ToursAction.tourError({ tourId, error: String(error) }));
      throw error;
    }
  }

  dispatch(ToursAction.tourLoaded({ tourId, tour }));
  writeFinishedTour(uid, tourId, tour);
  return tour;
}

export async function completeTour(storedTour: TourDoc, uid: string, tourId: string, dispatch: Dispatch<ToursAction>, patch?: Partial<TourDoc>): Promise<void> {
  const patchData: Partial<TourDoc> = { ...storedTour, completed: true, step: patch ? patch.step : undefined, updatedAt: new Date().toISOString(), ...patch };
  await db.set(Selector.userTour(tourId), patchData, true);
  dispatch(ToursAction.tourPatch({ tourId, patch: patchData }));
  writeFinishedTour(uid, tourId, patchData);
}

export async function retakeTour(storedTour: TourDoc, uid: string, tourId: string, dispatch: Dispatch<ToursAction>): Promise<void> {
  const patchData: Partial<TourDoc> = { ...storedTour, completed: false, dismissed: false, step: 0, updatedAt: new Date().toISOString() };
  await db.set(Selector.userTour(tourId), patchData, true);
  dispatch(ToursAction.tourPatch({ tourId, patch: patchData }));
  writeFinishedTour(uid, tourId, patchData);
}


export type ToursState = {
  byId: Record<string, TourDoc>;
  loaded: Record<string, boolean>;
  loading: Record<string, boolean>;
  error: Record<string, string | undefined>;
};

export const reduceTours = (state: ToursState = initialToursState, action: ToursAction): ToursState => {
  switch (action.type) {
    case 'tours/TOUR_LOADING':
      return {
        ...state,
        loading: {
          ...state.loading,
          [action.tourId]: true,
        },
        error: {
          ...state.error,
          [action.tourId]: undefined,
        },
      };
    case 'tours/TOUR_LOADED':
      return {
        ...state,
        byId: {
          ...state.byId,
          [action.tourId]: action.tour,
        },
        loaded: {
          ...state.loaded,
          [action.tourId]: true,
        },
        loading: {
          ...state.loading,
          [action.tourId]: false,
        },
        error: {
          ...state.error,
          [action.tourId]: undefined,
        },
      };
    case 'tours/TOUR_ERROR':
      return {
        ...state,
        loading: {
          ...state.loading,
          [action.tourId]: false,
        },
        error: {
          ...state.error,
          [action.tourId]: action.error,
        },
      };
    case 'tours/TOUR_PATCH': {
      const current = state.byId[action.tourId] ?? TourDoc.DEFAULT;
      return {
        ...state,
        byId: {
          ...state.byId,
          [action.tourId]: TourDoc.withDefaults({ ...current, ...action.patch }),
        },
        loaded: {
          ...state.loaded,
          [action.tourId]: true,
        },
        loading: {
          ...state.loading,
          [action.tourId]: false,
        },
        error: {
          ...state.error,
          [action.tourId]: undefined,
        },
      };
    }
    default:
      return state;
  }
};

export const initialToursState: ToursState = {
  byId: {},
  loaded: {},
  loading: {},
  error: {},
};
