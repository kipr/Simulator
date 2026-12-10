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
import CompletionSaves from './completionSaves';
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

const limitedChallengeCompletionSaves = new CompletionSaves<LimitedChallengeCompletion>();

/** The current in-flight save for `challengeId`, if any. */
export function limitedChallengeCompletionSaveInflight(challengeId: string): Promise<void> | undefined {
  return limitedChallengeCompletionSaves.inflight(challengeId);
}

const getSaveEntry = (challengeId: string, original: LimitedChallengeCompletion) => {
  const entry = store.getState().limitedChallengeCompletions[challengeId];
  // Edits during a save can make the entry Saveable again, but keep its original baseline.
  if (
    (entry?.type === Async.Type.Saving || entry?.type === Async.Type.Saveable) &&
    entry.original === original
  ) return entry;
};

const finishSave = async (
  challengeId: string,
  current: Async.Saving<LimitedChallengeCompletionBrief, LimitedChallengeCompletion>,
  pending: Promise<void>,
  isCurrent: () => boolean,
) => {
  try {
    await pending;
  } catch (error) {
    if (!isCurrent()) throw error;
    const latest = getSaveEntry(challengeId, current.original);
    if (latest) {
      store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
        challengeCompletion: Async.saveFailed({
          brief: current.brief,
          original: current.original,
          value: latest.value,
          error: errorToAsyncError(error),
        }),
        challengeId,
      }));
    }
    throw error;
  }

  if (!isCurrent()) return;
  const latest = getSaveEntry(challengeId, current.original);
  if (!latest) return;

  const brief = LimitedChallengeCompletionBrief.fromCompletion(current.value);
  const next = latest.value === current.value
    ? Async.loaded({ brief, value: current.value })
    : Async.saveable({ brief, original: current.value, value: latest.value });
  store.dispatch(LimitedChallengeCompletionsAction.setLimitedChallengeCompletionInternal({
    challengeCompletion: next,
    challengeId,
  }));
};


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
      const current = state[action.challengeId];
      // Keep unsaved local edits even when no write is in flight (e.g. before a retry).
      if (
        limitedChallengeCompletionSaves.inflight(action.challengeId) !== undefined ||
        current?.type === Async.Type.Saveable ||
        current?.type === Async.Type.SaveFailed ||
        current?.type === Async.Type.Loading
      ) return state;
      void load(action.challengeId, current);
      return {
        ...state,
        [action.challengeId]: Async.loading({ brief: Async.brief(current) }),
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
      const keepalive = action.keepalive === true;
      if (!current) return state;
      if (
        current.type !== Async.Type.Saveable &&
        current.type !== Async.Type.SaveFailed &&
        !(keepalive && current.type === Async.Type.Saving)
      ) return state;
      const saving = Async.saving({
        brief: current.brief,
        original: current.original,
        value: current.value,
      });
      if (!limitedChallengeCompletionSaves.start(
        action.challengeId, saving.value, keepalive,
        (mode, signal) => {
          if (mode === 'reconcile' && !getSaveEntry(action.challengeId, saving.original)) return;
          const selector = Selector.limitedChallengeCompletion(action.challengeId);
          // Include the leaderboard display name in the body that counts against the budget.
          const displayName = auth.currentUser?.displayName || auth.currentUser?.email || 'Anonymous';
          const value = { ...saving.value, displayName };
          if (mode === 'replacement') return db.trySetKeepalive(selector, value, signal);
          return db.set(selector, value, false, { keepalive, signal });
        },
        (pending, isCurrent) => finishSave(action.challengeId, saving, pending, isCurrent),
      )) return state;
      return {
        ...state,
        [action.challengeId]: saving,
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
