import { OuterObjectPatch } from 'symmetry/dist';

import store from '..';
import { LimitedChallengeCompletions } from '../State';
import Async from "../State/Async";
import Scene from '../State/Scene';
import LimitedChallengeCompletion, { AsyncLimitedChallengeCompletion, LimitedChallengeCompletionBrief } from '../State/LimitedChallengeCompletion';
import PredicateCompletion from '../State/ChallengeCompletion/PredicateCompletion';

import Selector from '../../db/Selector';
import db from '../../db';
import DbError from '../../db/Error';
import { auth } from '../../firebase/firebase';

import { errorToAsyncError, mutate } from './util';
import construct from '../../util/redux/construct';
import Dict from '../../util/objectOps/Dict';
import { ReferenceFramewUnits } from '../../util/math/unitMath';

import ProgrammingLanguage from '../../programming/compiler/ProgrammingLanguage';

function predicateSuccessComplete(success?: PredicateCompletion): boolean {
  return !!(success?.exprStates?.completion);
}

function maybeStampLimitedBestCompletionTime(
  completion: LimitedChallengeCompletion,
  previousSuccess: PredicateCompletion | undefined,
  nextSuccess: PredicateCompletion | undefined
): void {
  if (
    predicateSuccessComplete(nextSuccess) &&
    !predicateSuccessComplete(previousSuccess) &&
    completion.bestCompletionTime === undefined
  ) {
    completion.bestCompletionTime = new Date().toISOString();
  }
}

function clearBestCompletionTimeIfFailureActive(completion: LimitedChallengeCompletion): void {
  if (PredicateCompletion.isFailureRootSatisfied(completion.failure)) {
    completion.bestCompletionTime = undefined;
  }
}

export namespace LimitedChallengeCompletionsAction {
  export interface LoadLimitedChallengeCompletion {
    type: 'limited-challenge-completions/load-challenge-completion';
    challengeId: string;
  }

  export const loadLimitedChallengeCompletion = construct<LoadLimitedChallengeCompletion>('limited-challenge-completions/load-challenge-completion');

  export interface CreateLimitedChallengeCompletion {
    type: 'limited-challenge-completions/create-challenge-completion';
    challengeId: string;
    challengeCompletion: LimitedChallengeCompletion;
  }

  export const createLimitedChallengeCompletion = construct<CreateLimitedChallengeCompletion>('limited-challenge-completions/create-challenge-completion');

  export interface SaveLimitedChallengeCompletion {
    type: 'limited-challenge-completions/save-challenge-completion';
    challengeId: string;
    /** Sent when the page is hiding or closing so the browser finishes the request. */
    keepalive?: boolean;
  }

  export const saveLimitedChallengeCompletion = construct<SaveLimitedChallengeCompletion>('limited-challenge-completions/save-challenge-completion');

  export interface RemoveLimitedChallengeCompletion {
    type: 'limited-challenge-completions/remove-challenge-completion';
    challengeId: string;
  }

  export const removeLimitedChallengeCompletion = construct<RemoveLimitedChallengeCompletion>('limited-challenge-completions/remove-challenge-completion');

  export interface SetLimitedChallengeCompletionInternal {
    type: 'limited-challenge-completions/set-challenge-completion-internal';
    challengeId: string;
    challengeCompletion: AsyncLimitedChallengeCompletion;
  }

  export const setLimitedChallengeCompletionInternal = construct<SetLimitedChallengeCompletionInternal>('limited-challenge-completions/set-challenge-completion-internal');

  export interface SetSuccessPredicateCompletion {
    type: 'limited-challenge-completions/set-success-predicate-completion';
    challengeId: string;
    success?: PredicateCompletion;
  }

  export const setSuccessPredicateCompletion = construct<SetSuccessPredicateCompletion>('limited-challenge-completions/set-success-predicate-completion');

  export interface SetFailurePredicateCompletion {
    type: 'limited-challenge-completions/set-failure-predicate-completion';
    challengeId: string;
    failure?: PredicateCompletion;
  }

  export const setFailurePredicateCompletion = construct<SetFailurePredicateCompletion>('limited-challenge-completions/set-failure-predicate-completion');

  export interface RemoveEventState {
    type: 'limited-challenge-completions/remove-event-state';
    challengeId: string;
    eventId: string;
  }

  export const removeEventState = construct<RemoveEventState>('limited-challenge-completions/remove-event-state');

  export interface SetEventState {
    type: 'limited-challenge-completions/set-event-state';
    challengeId: string;
    eventId: string;
    eventState: boolean;
  }

  export const setEventState = construct<SetEventState>('limited-challenge-completions/set-event-state');

  export interface SetEventStates {
    type: 'limited-challenge-completions/set-event-states';
    challengeId: string;
    eventStates: Dict<boolean>;
  }

  export const setEventStates = construct<SetEventStates>('limited-challenge-completions/set-event-states');

  export interface SetEventStatesAndPredicateCompletions {
    type: 'limited-challenge-completions/set-event-states-and-predicate-completions';
    challengeId: string;
    eventStates: Dict<boolean>;
    success?: PredicateCompletion;
    failure?: PredicateCompletion;
  }

  export const setEventStatesAndPredicateCompletions = construct<SetEventStatesAndPredicateCompletions>('limited-challenge-completions/set-event-states-and-predicate-completions');

  export interface SetSceneDiff {
    type: 'limited-challenge-completions/set-scene-diff';
    challengeId: string;
    sceneDiff: OuterObjectPatch<Scene>;
  }

  export const setSceneDiff = construct<SetSceneDiff>('limited-challenge-completions/set-scene-diff');

  export interface ResetLimitedChallengeCompletion {
    type: 'limited-challenge-completions/reset-challenge-completion';
    challengeId: string;
  }

  export const resetLimitedChallengeCompletion = construct<ResetLimitedChallengeCompletion>('limited-challenge-completions/reset-challenge-completion');

  export interface SetCode {
    type: 'limited-challenge-completions/set-code';
    challengeId: string;
    language: ProgrammingLanguage;
    code: string;
  }

  export const setCode = construct<SetCode>('limited-challenge-completions/set-code');

  export interface SetCurrentLanguage {
    type: 'limited-challenge-completions/set-current-language';
    challengeId: string;
    language: ProgrammingLanguage;
  }

  export const setCurrentLanguage = construct<SetCurrentLanguage>('limited-challenge-completions/set-current-language');

  export interface SetRobotLinkOrigins {
    type: 'limited-challenge-completions/set-robot-link-origins';
    challengeId: string;
    robotLinkOrigins: Dict<Dict<ReferenceFramewUnits>>;
  }

  export const setRobotLinkOrigins = construct<SetRobotLinkOrigins>('limited-challenge-completions/set-robot-link-origins');

  // New action for recording best completion time
  export interface RecordBestCompletion {
    type: 'limited-challenge-completions/record-best-completion';
    challengeId: string;
    runtimeMs: number;
  }

  export const recordBestCompletion = construct<RecordBestCompletion>('limited-challenge-completions/record-best-completion');
}

export type LimitedChallengeCompletionsAction = (
  LimitedChallengeCompletionsAction.LoadLimitedChallengeCompletion |
  LimitedChallengeCompletionsAction.CreateLimitedChallengeCompletion |
  LimitedChallengeCompletionsAction.SaveLimitedChallengeCompletion |
  LimitedChallengeCompletionsAction.RemoveLimitedChallengeCompletion |
  LimitedChallengeCompletionsAction.SetLimitedChallengeCompletionInternal |
  LimitedChallengeCompletionsAction.SetSuccessPredicateCompletion |
  LimitedChallengeCompletionsAction.SetFailurePredicateCompletion |
  LimitedChallengeCompletionsAction.RemoveEventState |
  LimitedChallengeCompletionsAction.SetEventState |
  LimitedChallengeCompletionsAction.SetEventStates |
  LimitedChallengeCompletionsAction.SetEventStatesAndPredicateCompletions |
  LimitedChallengeCompletionsAction.SetSceneDiff |
  LimitedChallengeCompletionsAction.ResetLimitedChallengeCompletion |
  LimitedChallengeCompletionsAction.SetCode |
  LimitedChallengeCompletionsAction.SetCurrentLanguage |
  LimitedChallengeCompletionsAction.SetRobotLinkOrigins |
  LimitedChallengeCompletionsAction.RecordBestCompletion
);

const DEFAULT_LIMITED_CHALLENGE_COMPLETIONS: LimitedChallengeCompletions = {
};

const create = async (challengeId: string, next: Async.Creating<LimitedChallengeCompletion>) => {
  try {
    // Include displayName from current user for leaderboard
    const displayName = auth.currentUser?.displayName || auth.currentUser?.email || 'Anonymous';
    const valueWithDisplayName = { ...next.value, displayName };
    await db.set(Selector.limitedChallengeCompletion(challengeId), valueWithDisplayName);
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: Async.loaded({
        brief: LimitedChallengeCompletionBrief.fromCompletion(next.value),
        value: next.value
      }),
      challengeId,
    }));
  } catch (error) {
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: Async.createFailed({
        value: next.value,
        error: errorToAsyncError(error),
      }),
      challengeId,
    }));
  }
};

const limitedChallengeCompletionSaves = new Map<string, Promise<void>>();

/** The in-flight save for `challengeId`, if one has not finished yet. */
export function limitedChallengeCompletionSaveInflight(challengeId: string): Promise<void> | undefined {
  return limitedChallengeCompletionSaves.get(challengeId);
}

const save = async (
  challengeId: string,
  current: Async.Saveable<LimitedChallengeCompletionBrief, LimitedChallengeCompletion>,
  keepalive?: boolean,
) => {
  try {
    // Include displayName from current user for leaderboard
    const displayName = auth.currentUser?.displayName || auth.currentUser?.email || 'Anonymous';
    const valueWithDisplayName = { ...current.value, displayName };
    await db.set(Selector.limitedChallengeCompletion(challengeId), valueWithDisplayName, false, { keepalive });

    const latestState = store.getState().limitedChallengeCompletions[challengeId];
    const latest = Async.latestValue(latestState);
    // A newer save already owns the record. Leave its Saving state in place.
    if (latestState?.type === Async.Type.Saving && latest !== current.value) return;

    let next: AsyncLimitedChallengeCompletion;
    if (latest === current.value) {
      next = Async.loaded({
        brief: current.brief,
        value: current.value
      });
    } else {
      next = Async.saveable({
        brief: current.brief,
        original: current.value,
        value: latest,
      });
    }
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: next,
      challengeId,
    }));
  } catch (error) {
    const latestState = store.getState().limitedChallengeCompletions[challengeId];
    const latest = Async.latestValue(latestState);
    if (latestState?.type === Async.Type.Saving && latest !== current.value) throw error;
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: Async.saveFailed({
        brief: current.brief,
        original: current.original,
        value: latest ?? current.value,
        error: errorToAsyncError(error),
      }),
      challengeId,
    }));
    throw error;
  }
};

function trackLimitedChallengeCompletionSave(challengeId: string, work: () => Promise<void>): Promise<void> {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const tracked = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  limitedChallengeCompletionSaves.set(challengeId, tracked);
  void tracked.catch(() => undefined);
  void (async () => {
    try {
      await work();
      resolve();
    } catch (error) {
      reject(error);
    } finally {
      if (limitedChallengeCompletionSaves.get(challengeId) === tracked) {
        limitedChallengeCompletionSaves.delete(challengeId);
      }
    }
  })();
  return tracked;
}

const load = async (challengeId: string, current: AsyncLimitedChallengeCompletion | undefined) => {
  const brief = Async.brief(current);
  try {
    const value = await db.get<LimitedChallengeCompletion>(Selector.limitedChallengeCompletion(challengeId));
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: Async.loaded({ brief, value }),
      challengeId,
    }));
  } catch (error) {
    // If not found (404), create a new completion with default values from the challenge
    if (DbError.is(error) && error.code === DbError.CODE_NOT_FOUND) {
      // Get the challenge to use its default code
      const challenge = Async.latestValue(store.getState().limitedChallenges[challengeId]);
      
      const newCompletion: LimitedChallengeCompletion = challenge
        ? {
          ...LimitedChallengeCompletion.EMPTY,
          code: challenge.code,
          currentLanguage: challenge.defaultLanguage,
        }
        : LimitedChallengeCompletion.EMPTY;
      
      // Create the completion (this will save it to the database)
      const creating = Async.creating({ value: newCompletion });
      void create(challengeId, creating);
      
      store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
        challengeCompletion: creating,
        challengeId,
      }));
      return;
    }

    // For other errors, set to loadFailed
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: Async.loadFailed({ brief, error: errorToAsyncError(error) }),
      challengeId,
    }));
  }
};

const remove = async (challengeId: string, next: Async.Deleting<LimitedChallengeCompletionBrief, LimitedChallengeCompletion>) => {
  try {
    await db.delete(Selector.limitedChallengeCompletion(challengeId));
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({ challengeId, challengeCompletion: undefined }));
  } catch (error) {
    store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
      challengeCompletion: Async.deleteFailed({ brief: next.brief, value: next.value, error: errorToAsyncError(error) }),
      challengeId,
    }));
  }
};

export const reduceLimitedChallengeCompletions = (state: LimitedChallengeCompletions = DEFAULT_LIMITED_CHALLENGE_COMPLETIONS, action: LimitedChallengeCompletionsAction): LimitedChallengeCompletions => {
  switch (action.type) {
    case 'limited-challenge-completions/load-challenge-completion': {
      void load(action.challengeId, state[action.challengeId]);
      return {
        ...state,
        [action.challengeId]: Async.loading({ brief: Async.brief(state[action.challengeId]) }),
      };
    }
    case 'limited-challenge-completions/create-challenge-completion': {
      const creating = Async.creating({ value: action.challengeCompletion });
      void create(action.challengeId, creating);
      return {
        ...state,
        [action.challengeId]: creating,
      };
    }
    case 'limited-challenge-completions/save-challenge-completion': {
      const current = state[action.challengeId];
      if (!current) return state;
      // One request at a time. Edits that land while this is in flight stay
      // Saveable and are sent by the next save.
      if (limitedChallengeCompletionSaves.has(action.challengeId)) return state;
      if (current.type !== Async.Type.Saveable && current.type !== Async.Type.SaveFailed) return state;
      const saveable: Async.Saveable<LimitedChallengeCompletionBrief, LimitedChallengeCompletion> = {
        type: Async.Type.Saveable,
        brief: current.brief,
        original: current.original,
        value: current.value,
      };
      void trackLimitedChallengeCompletionSave(
        action.challengeId,
        () => save(action.challengeId, saveable, action.keepalive),
      );
      return {
        ...state,
        [action.challengeId]: Async.saving({
          brief: current.brief,
          original: current.original,
          value: current.value,
        }),
      };
    }
    case 'limited-challenge-completions/remove-challenge-completion': {
      const current = state[action.challengeId];
      const deleting = Async.deleting({
        brief: Async.brief(current),
        value: Async.latestValue(current)
      });

      void remove(action.challengeId, deleting);

      return {
        ...state,
        [action.challengeId]: deleting,
      };
    }
    case 'limited-challenge-completions/set-challenge-completion-internal': return {
      ...state,
      [action.challengeId]: action.challengeCompletion,
    };
    case 'limited-challenge-completions/set-success-predicate-completion': return mutate(state, action.challengeId, completion => {
      const prev = completion.success;
      completion.success = action.success;
      maybeStampLimitedBestCompletionTime(completion, prev, action.success);
      clearBestCompletionTimeIfFailureActive(completion);
    });
    case 'limited-challenge-completions/set-failure-predicate-completion': return mutate(state, action.challengeId, completion => {
      completion.failure = action.failure;
      clearBestCompletionTimeIfFailureActive(completion);
    });
    case 'limited-challenge-completions/remove-event-state': return mutate(state, action.challengeId, completion => {
      delete completion.eventStates[action.eventId];
    });
    case 'limited-challenge-completions/set-event-state': return mutate(state, action.challengeId, completion => {
      completion.eventStates[action.eventId] = action.eventState;
    });
    case 'limited-challenge-completions/set-event-states': return mutate(state, action.challengeId, completion => {
      completion.eventStates = action.eventStates;
    });
    case 'limited-challenge-completions/set-event-states-and-predicate-completions': return mutate(state, action.challengeId, completion => {
      const prev = completion.success;
      completion.eventStates = action.eventStates;
      completion.success = action.success;
      completion.failure = action.failure;
      maybeStampLimitedBestCompletionTime(completion, prev, action.success);
      clearBestCompletionTimeIfFailureActive(completion);
    });
    case 'limited-challenge-completions/set-scene-diff': return mutate(state, action.challengeId, completion => {
      completion.serializedSceneDiff = JSON.stringify(action.sceneDiff);
    });
    case 'limited-challenge-completions/reset-challenge-completion': return mutate(state, action.challengeId, completion => {
      completion.eventStates = {};
      completion.success = undefined;
      completion.failure = undefined;
      completion.serializedSceneDiff = JSON.stringify({ t: "o" });
    });
    case 'limited-challenge-completions/set-code': return mutate(state, action.challengeId, completion => {
      completion.code[action.language] = action.code;
    });
    case 'limited-challenge-completions/set-current-language': return mutate(state, action.challengeId, completion => {
      completion.currentLanguage = action.language;
    });
    case 'limited-challenge-completions/set-robot-link-origins': return mutate(state, action.challengeId, completion => {
      completion.robotLinkOrigins = action.robotLinkOrigins;
    });
    case 'limited-challenge-completions/record-best-completion': return mutate(state, action.challengeId, completion => {
      const failed = PredicateCompletion.isFailureRootSatisfied(completion.failure);
      if (failed) {
        completion.bestCompletionTime = undefined;
      }
      // Only update best runtime if this is a better time (or first completion)
      if (completion.bestRuntimeMs === undefined || action.runtimeMs < completion.bestRuntimeMs) {
        completion.bestRuntimeMs = action.runtimeMs;
      }
      // Only record completion time the first time the user successfully completes
      if (!failed && completion.bestCompletionTime === undefined) {
        completion.bestCompletionTime = new Date().toISOString();
      }
    });
    default: return state;
  }
};
