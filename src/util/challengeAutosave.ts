import AutosaveController, { AutosaveFlushOptions } from './autosave';

/** Wait for the active save and any keepalive replacements before checking for cleanup. */
export async function waitForCompletionSaves(inflight: () => Promise<void> | undefined): Promise<void> {
  for (let pending = inflight(); pending !== undefined; pending = inflight()) {
    try {
      await pending;
    } catch (error) {
      // A superseded failure is handled by the replacement; a final failure must reach autosave.
      const replacement = inflight();
      if (replacement === undefined || replacement === pending) throw error;
    }
  }
}

type ChallengeKind = 'normal' | 'limited';

interface ChallengeAutosaveOptions {
  kind?: ChallengeKind;
  isDirty: (challengeId: string) => boolean;
  snapshot: (challengeId: string) => void;
  save: (challengeId: string, keepalive: boolean) => Promise<void>;
}

interface ChallengeSave {
  id: string;
  controller: AutosaveController;
  options: ChallengeAutosaveOptions;
  owner: ChallengeAutosave | undefined;
}

// Normal and limited completions live in separate Redux slices, even for the same ID.
const controllersByKind: Record<ChallengeKind, Map<string, ChallengeSave>> = {
  normal: new Map(),
  limited: new Map(),
};

function allControllers(): AutosaveController[] {
  return Object.values(controllersByKind).flatMap(registry =>
    Array.from(registry.values(), entry => entry.controller));
}

/** Stop background saves after sign-out, including challenges whose pages already unmounted. */
export function disposeChallengeAutosaves(): void {
  for (const controller of allControllers()) controller.dispose();
}

/** Keeps one controller per completion, even when its page unmounts and reopens. */
export default class ChallengeAutosave {
  private readonly controllers_: Map<string, ChallengeSave>;
  private current_: ChallengeSave | undefined;

  constructor(challengeId: string, private readonly options_: ChallengeAutosaveOptions) {
    this.controllers_ = controllersByKind[options_.kind ?? 'normal'];
    this.current_ = this.controllerFor_(challengeId);
  }

  markDirty(): void {
    if (this.current_?.owner === this) this.current_.controller.markDirty();
  }

  flush(options?: AutosaveFlushOptions): Promise<void> {
    return this.current_?.owner === this ? this.current_.controller.flush(options) : Promise.resolve();
  }

  async flushAll(options?: AutosaveFlushOptions): Promise<void> {
    // Logout must wait for detached controllers too, even if one save fails early.
    const results = await Promise.allSettled(allControllers().map(controller => controller.flush(options)));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }
  }

  switchChallenge(challengeId: string): void {
    const previous = this.current_;
    if (previous?.owner !== this || previous.id === challengeId) return;
    this.detach_(previous);
    this.current_ = this.controllerFor_(challengeId);
  }

  dispose(): void {
    const current = this.current_;
    this.current_ = undefined;
    if (current?.owner === this) this.detach_(current);
  }

  private controllerFor_(challengeId: string): ChallengeSave {
    const controllers = this.controllers_;
    const existing = controllers.get(challengeId);
    if (existing) {
      existing.options = this.options_;
      existing.owner = this;
      existing.controller.resume();
      return existing;
    }

    const entry: ChallengeSave = {
      id: challengeId,
      options: this.options_,
      owner: this,
      controller: new AutosaveController({
        // A write that settles after sign-out must not start a trailing save.
        isDirty: () => controllers.get(challengeId) === entry && entry.options.isDirty(challengeId),
        save: ({ keepalive }) => {
          const { owner, options } = entry;
          if (owner && options.isDirty(challengeId)) options.snapshot(challengeId);
          return options.save(challengeId, keepalive);
        },
        onDispose: () => {
          entry.owner = undefined;
          controllers.delete(challengeId);
        },
      }),
    };
    controllers.set(challengeId, entry);
    return entry;
  }

  private detach_(entry: ChallengeSave): void {
    // Capture the outgoing scene now; a trailing save or retry may run on another page.
    if (entry.options.isDirty(entry.id)) entry.options.snapshot(entry.id);
    entry.owner = undefined;
    entry.controller.flushAndDispose();
  }
}
