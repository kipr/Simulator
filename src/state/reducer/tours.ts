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
    if (!(tour.completed || tour.dismissed)) return undefined;
    return tour;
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
    if (!(tour.completed || tour.dismissed)) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify({ ...tour, version }));
  } catch {
    // The cache is best-effort; a storage failure must not mask a successful server operation.
  }
}

function clearFinishedTour(uid: string, tourId: string): void {
  try {
    browserStorage()?.removeItem(finishedTourStorageKey(uid, tourId, clientTourVersion()));
  } catch {
    // Retaking the tour succeeded even if the cached entry could not be removed.
  }
}

export async function fetchTourIfNeeded(
  uid: string,
  tourId: string,
  dispatch: Dispatch<ToursAction>,
  state: ReduxState
): Promise<TourDoc> {

  console.log('fetchTourIfNeeded state:', state);
  console.log('tours:', state?.tours);
  console.log('loaded:', state?.tours?.loaded);
  console.log('loading:', state?.tours?.loading);

  if (state.tours.loaded[tourId] || state.tours.loading[tourId]) {
    return state.tours.byId[tourId] ?? TourDoc.DEFAULT;
  }

  // Finished tours are optional. Remembering them skips a read on later pages.
  // An unfinished tour is still fetched so it can resume at the right step.
  const remembered = readFinishedTour(uid, tourId);
  if (remembered) {
    dispatch(ToursAction.tourLoaded({ tourId, tour: remembered }));
    return remembered;
  }

  dispatch(ToursAction.tourLoading({ tourId }));

  try {
    const raw = await db.get<TourDoc>(Selector.userTour(tourId));
    const tour = TourDoc.withDefaults(raw);

    dispatch(ToursAction.tourLoaded({ tourId, tour }));
    if (tour.completed || tour.dismissed) writeFinishedTour(uid, tourId, tour);

    return tour;
  } catch (error) {
    if (DbError.is(error) && error.code === DbError.CODE_NOT_FOUND) {
      console.log(`Tour with id ${tourId} not found for user ${uid}, loading default tour.`);

      dispatch(ToursAction.tourLoaded({
        tourId,
        tour: TourDoc.DEFAULT,
      }));

      return TourDoc.DEFAULT;
    }

    dispatch(ToursAction.tourError({
      tourId,
      error: String(error),
    }));

    throw error;
  }
}

export async function completeTour(storedTour: TourDoc, uid: string, tourId: string, dispatch: Dispatch<ToursAction>, patch?: Partial<TourDoc>): Promise<void> {
  const patchData: Partial<TourDoc> = { ...storedTour, completed: true, step: patch ? patch.step : undefined, updatedAt: new Date().toISOString(), ...patch };
  await db.set(Selector.userTour(tourId), patchData, true);
  dispatch(ToursAction.tourPatch({ tourId, patch: patchData }));
  writeFinishedTour(uid, tourId, patchData);
}

export async function retakeTour(storedTour: TourDoc, uid: string, tourId: string, dispatch: Dispatch<ToursAction>): Promise<void> {
  const patchData: Partial<TourDoc> = { ...storedTour, completed: false, step: 0, updatedAt: new Date().toISOString() };
  await db.set(Selector.userTour(tourId), patchData, true);
  dispatch(ToursAction.tourPatch({ tourId, patch: patchData }));
  clearFinishedTour(uid, tourId);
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
