import { OuterObjectPatch } from 'symmetry/dist';

import store from '..';
import { ChallengeCompletions } from '../State';
import Async from "../State/Async";
import Scene from '../State/Scene';
import ChallengeCompletion, { AsyncChallengeCompletion, ChallengeCompletionBrief } from '../State/ChallengeCompletion';
import PredicateCompletion from '../State/ChallengeCompletion/PredicateCompletion';

import Selector from '../../db/Selector';
import db from '../../db';

import { deferAfterReducer, errorToAsyncError, mutate } from './util';
import construct from '../../util/redux/construct';
import Dict from '../../util/objectOps/Dict';
import { ReferenceFramewUnits } from '../../util/math/unitMath';

import ProgrammingLanguage from '../../programming/compiler/ProgrammingLanguage';

function predicateSuccessComplete(success?: PredicateCompletion): boolean {
  return !!(success?.exprStates?.completion);
}

function maybeStampChallengeCompletedAt(
  challenge: ChallengeCompletion,
  previousSuccess: PredicateCompletion | undefined,
  nextSuccess: PredicateCompletion | undefined
): void {
  if (
    predicateSuccessComplete(nextSuccess) &&
    !predicateSuccessComplete(previousSuccess) &&
    challenge.completedAt === undefined
  ) {
    challenge.completedAt = new Date().toISOString();
  }
}

function clearCompletedAtIfFailureActive(challenge: ChallengeCompletion): void {
  if (PredicateCompletion.isFailureRootSatisfied(challenge.failure)) {
    challenge.completedAt = undefined;
  }
}

export namespace ChallengeCompletionsAction {
  export interface LoadChallengeCompletion {
    type: 'challenge-completions/load-challenge-completion';
    challengeId: string;
  }

  export const loadChallengeCompletion = construct<LoadChallengeCompletion>('challenge-completions/load-challenge-completion');

  export interface CreateChallengeCompletion {
    type: 'challenge-completions/create-challenge-completion';
    challengeId: string;
    challengeCompletion: ChallengeCompletion;
  }

  export const createChallengeCompletion = construct<CreateChallengeCompletion>('challenge-completions/create-challenge-completion');

  export interface SaveChallengeCompletion {
    type: 'challenge-completions/save-challenge-completion';
    challengeId: string;
    /** Sent when the page is hiding or closing so the browser finishes the request. */
    keepalive?: boolean;
  }

  export const saveChallengeCompletion = construct<SaveChallengeCompletion>('challenge-completions/save-challenge-completion');

  export interface RemoveChallengeCompletion {
    type: 'challenge-completions/remove-challenge-completion';
    challengeId: string;
  }

  export const removeChallenge = construct<RemoveChallengeCompletion>('challenge-completions/remove-challenge-completion');

  export interface SetChallengeCompletionInternal {
    type: 'challenge-completions/set-challenge-completion-internal';
    challengeId: string;
    challengeCompletion: AsyncChallengeCompletion;
  }

  export const setChallengeCompletionInternal = construct<SetChallengeCompletionInternal>('challenge-completions/set-challenge-completion-internal');

  export interface SetSuccessPredicateCompletion {
    type: 'challenge-completions/set-success-predicate-completion';
    challengeId: string;
    success?: PredicateCompletion;
  }

  export const setSuccessPredicateCompletion = construct<SetSuccessPredicateCompletion>('challenge-completions/set-success-predicate-completion');

  export interface SetFailurePredicateCompletion {
    type: 'challenge-completions/set-failure-predicate-completion';
    challengeId: string;
    failure?: PredicateCompletion;
  }

  export const setFailurePredicateCompletion = construct<SetFailurePredicateCompletion>('challenge-completions/set-failure-predicate-completion');

  export interface RemoveEventState {
    type: 'challenge-completions/remove-event-state';
    challengeId: string;
    eventId: string;
  }

  export const removeEventState = construct<RemoveEventState>('challenge-completions/remove-event-state');

  export interface SetEventState {
    type: 'challenge-completions/set-event-state';
    challengeId: string;
    eventId: string;
    eventState: boolean;
  }

  export const setEventState = construct<SetEventState>('challenge-completions/set-event-state');

  export interface SetEventStates {
    type: 'challenge-completions/set-event-states';
    challengeId: string;
    eventStates: Dict<boolean>;
  }

  export const setEventStates = construct<SetEventStates>('challenge-completions/set-event-states');

  export interface SetEventStatesAndPredicateCompletions {
    type: 'challenge-completions/set-event-states-and-predicate-completions';
    challengeId: string;
    eventStates: Dict<boolean>;
    success?: PredicateCompletion;
    failure?: PredicateCompletion;
  }

  export const setEventStatesAndPredicateCompletions = construct<SetEventStatesAndPredicateCompletions>('challenge-completions/set-event-states-and-predicate-completions');

  export interface SetSceneDiff {
    type: 'challenge-completions/set-scene-diff';
    challengeId: string;
    sceneDiff: OuterObjectPatch<Scene>;
  }

  export const setSceneDiff = construct<SetSceneDiff>('challenge-completions/set-scene-diff');

  export interface ResetChallengeCompletion {
    type: 'challenge-completions/reset-challenge-completion';
    challengeId: string;
  }

  export const resetChallengeCompletion = construct<ResetChallengeCompletion>('challenge-completions/reset-challenge-completion');

  export interface SetCode {
    type: 'challenge-completions/set-code';
    challengeId: string;
    language: ProgrammingLanguage;
    code: string;
  }

  export const setCode = construct<SetCode>('challenge-completions/set-code');

  export interface SetCurrentLanguage {
    type: 'challenge-completions/set-current-language';
    challengeId: string;
    language: ProgrammingLanguage;
  }

  export const setCurrentLanguage = construct<SetCurrentLanguage>('challenge-completions/set-current-language');

  export interface SetRobotLinkOrigins {
    type: 'challenge-completions/set-robot-link-origins';
    challengeId: string;
    robotLinkOrigins: Dict<Dict<ReferenceFramewUnits>>;
  }

  export const setRobotLinkOrigins = construct<SetRobotLinkOrigins>('challenge-completions/set-robot-link-origins');
}

export type ChallengeCompletionsAction = (
  ChallengeCompletionsAction.LoadChallengeCompletion |
  ChallengeCompletionsAction.CreateChallengeCompletion |
  ChallengeCompletionsAction.SaveChallengeCompletion |
  ChallengeCompletionsAction.RemoveChallengeCompletion |
  ChallengeCompletionsAction.SetChallengeCompletionInternal |
  ChallengeCompletionsAction.SetSuccessPredicateCompletion |
  ChallengeCompletionsAction.SetFailurePredicateCompletion |
  ChallengeCompletionsAction.RemoveEventState |
  ChallengeCompletionsAction.SetEventState |
  ChallengeCompletionsAction.SetEventStates |
  ChallengeCompletionsAction.SetEventStatesAndPredicateCompletions |
  ChallengeCompletionsAction.SetSceneDiff |
  ChallengeCompletionsAction.ResetChallengeCompletion |
  ChallengeCompletionsAction.SetCode |
  ChallengeCompletionsAction.SetCurrentLanguage |
  ChallengeCompletionsAction.SetRobotLinkOrigins
);

const DEFAULT_CHALLENGE_COMPLETIONS: ChallengeCompletions = {
};

const create = async (challengeId: string, next: Async.Creating<ChallengeCompletion>) => {
  await deferAfterReducer();
  try {
    await db.set(Selector.challengeCompletion(challengeId), next.value);
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeCompletion: Async.loaded({
        brief: {},
        value: next.value
      }),
      challengeId,
    }));
  } catch (error) {
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeCompletion: Async.createFailed({
        value: next.value,
        error: errorToAsyncError(error),
      }),
      challengeId,
    }));
  }
};

const challengeCompletionSaves = new Map<string, Promise<void>>();

/** The in-flight save for `challengeId`, if one has not finished yet. */
export function challengeCompletionSaveInflight(challengeId: string): Promise<void> | undefined {
  return challengeCompletionSaves.get(challengeId);
}

const save = async (
  challengeId: string,
  current: Async.Saveable<ChallengeCompletionBrief, ChallengeCompletion>,
  keepalive?: boolean,
) => {
  try {
    await db.set(Selector.challengeCompletion(challengeId), current.value, false, { keepalive });

    const latestState = store.getState().challengeCompletions[challengeId];
    const latest = Async.latestValue(latestState);
    // A newer save already owns the record. Leave its Saving state in place.
    if (latestState?.type === Async.Type.Saving && latest !== current.value) return;

    let next: AsyncChallengeCompletion;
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
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeCompletion: next,
      challengeId,
    }));
  } catch (error) {
    const latestState = store.getState().challengeCompletions[challengeId];
    const latest = Async.latestValue(latestState);
    if (latestState?.type === Async.Type.Saving && latest !== current.value) throw error;
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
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

function trackChallengeCompletionSave(challengeId: string, work: () => Promise<void>): Promise<void> {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const tracked = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  challengeCompletionSaves.set(challengeId, tracked);
  void tracked.catch(() => undefined);
  void (async () => {
    try {
      await work();
      resolve();
    } catch (error) {
      reject(error);
    } finally {
      if (challengeCompletionSaves.get(challengeId) === tracked) {
        challengeCompletionSaves.delete(challengeId);
      }
    }
  })();
  return tracked;
}

const load = async (challengeId: string, current: AsyncChallengeCompletion | undefined) => {
  const brief = Async.brief(current);
  try {
    const value = await db.get<ChallengeCompletion>(Selector.challengeCompletion(challengeId));
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeCompletion: Async.loaded({ brief, value }),
      challengeId,
    }));
  } catch (error) {
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeCompletion: Async.loadFailed({ brief, error: errorToAsyncError(error) }),
      challengeId,
    }));
  }
};

const remove = async (challengeId: string, next: Async.Deleting<ChallengeCompletionBrief, ChallengeCompletion>) => {
  try {
    await db.delete(Selector.challengeCompletion(challengeId));
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({ challengeId, challengeCompletion: undefined }));
  } catch (error) {
    store.dispatch(ChallengeCompletionsAction.setChallengeCompletionInternal({
      challengeCompletion: Async.deleteFailed({ brief: next.brief, value: next.value, error: errorToAsyncError(error) }),
      challengeId,
    }));
  }
};

export const reduceChallengeCompletions = (state: ChallengeCompletions = DEFAULT_CHALLENGE_COMPLETIONS, action: ChallengeCompletionsAction): ChallengeCompletions => {
  switch (action.type) {
    case 'challenge-completions/load-challenge-completion': {
      void load(action.challengeId, state[action.challengeId]);
      return {
        ...state,
        [action.challengeId]: Async.loading({ brief: Async.brief(state[action.challengeId]) }),
      };
    }
    case 'challenge-completions/create-challenge-completion': {
      const creating = Async.creating({ value: action.challengeCompletion });
      void create(action.challengeId, creating);
      return {
        ...state,
        [action.challengeId]: creating,
      };
    }
    case 'challenge-completions/save-challenge-completion': {
      const current = state[action.challengeId];
      if (!current) return state;
      // One request at a time. Edits that land while this is in flight stay
      // Saveable (see Async.mutate) and are sent by the next save.
      if (challengeCompletionSaves.has(action.challengeId)) return state;
      if (current.type !== Async.Type.Saveable && current.type !== Async.Type.SaveFailed) return state;
      const saveable: Async.Saveable<ChallengeCompletionBrief, ChallengeCompletion> = {
        type: Async.Type.Saveable,
        brief: current.brief,
        original: current.original,
        value: current.value,
      };
      void trackChallengeCompletionSave(action.challengeId, () => save(action.challengeId, saveable, action.keepalive));
      return {
        ...state,
        [action.challengeId]: Async.saving({
          brief: current.brief,
          original: current.original,
          value: current.value,
        }),
      };
    }
    case 'challenge-completions/remove-challenge-completion': {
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
    case 'challenge-completions/set-challenge-completion-internal': return {
      ...state,
      [action.challengeId]: action.challengeCompletion,
    };
    case 'challenge-completions/set-success-predicate-completion': return mutate(state, action.challengeId, challenge => {
      const prev = challenge.success;
      challenge.success = action.success;
      maybeStampChallengeCompletedAt(challenge, prev, action.success);
      clearCompletedAtIfFailureActive(challenge);
    });
    case 'challenge-completions/set-failure-predicate-completion': return mutate(state, action.challengeId, challenge => {
      challenge.failure = action.failure;
      clearCompletedAtIfFailureActive(challenge);
    });
    case 'challenge-completions/remove-event-state': return mutate(state, action.challengeId, challenge => {
      delete challenge.eventStates[action.eventId];
    });
    case 'challenge-completions/set-event-state': return mutate(state, action.challengeId, challenge => {
      challenge.eventStates[action.eventId] = action.eventState;
    });
    case 'challenge-completions/set-event-states': return mutate(state, action.challengeId, challenge => {
      challenge.eventStates = action.eventStates;
    });
    case 'challenge-completions/set-event-states-and-predicate-completions': return mutate(state, action.challengeId, challenge => {
      const prev = challenge.success;
      challenge.eventStates = action.eventStates;
      challenge.success = action.success;
      challenge.failure = action.failure;
      maybeStampChallengeCompletedAt(challenge, prev, action.success);
      clearCompletedAtIfFailureActive(challenge);
    });
    case 'challenge-completions/set-scene-diff': return mutate(state, action.challengeId, challenge => {
      challenge.serializedSceneDiff = JSON.stringify(action.sceneDiff);
    });
    case 'challenge-completions/reset-challenge-completion': return mutate(state, action.challengeId, challenge => {
      challenge.eventStates = {};
      challenge.success = undefined;
      challenge.failure = undefined;
      challenge.completedAt = undefined;
      challenge.serializedSceneDiff = JSON.stringify({ t: "o" });
    });
    case 'challenge-completions/set-code': return mutate(state, action.challengeId, challenge => {
      challenge.code[action.language] = action.code;
    });
    case 'challenge-completions/set-current-language': return mutate(state, action.challengeId, challenge => {
      challenge.currentLanguage = action.language;
    });
    case 'challenge-completions/set-robot-link-origins': return mutate(state, action.challengeId, challenge => {
      challenge.robotLinkOrigins = action.robotLinkOrigins;
    });
    default: return state;
  }
};