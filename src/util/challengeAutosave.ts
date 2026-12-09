import AutosaveController from './autosave';

interface ChallengeAutosaveOptions {
  isDirty: (challengeId: string) => boolean;
  snapshot: (challengeId: string) => void;
  save: (challengeId: string, keepalive: boolean) => Promise<void>;
}

/** Keeps pending work scoped to its challenge when the page stays mounted. */
export default class ChallengeAutosave {
  private readonly controllers_ = new Map<string, AutosaveController>();
  private challengeId_: string | undefined;
  private current_: AutosaveController;

  constructor(challengeId: string, private readonly options_: ChallengeAutosaveOptions) {
    this.challengeId_ = challengeId;
    this.current_ = this.controllerFor_(challengeId);
  }

  markDirty(): void {
    this.current_.markDirty();
  }

  flush(): Promise<void> {
    return this.current_.flush();
  }

  switchChallenge(challengeId: string): void {
    const previousId = this.challengeId_;
    if (previousId === undefined || previousId === challengeId) return;

    const previous = this.current_;
    // Capture the outgoing scene now, even if a save is already in flight.
    if (this.options_.isDirty(previousId)) this.options_.snapshot(previousId);
    this.challengeId_ = challengeId;
    this.current_ = this.controllerFor_(challengeId);
    void previous.flush().then(() => this.releaseIfClean_(previousId, previous), () => undefined);
  }

  dispose(): void {
    const challengeId = this.challengeId_;
    if (challengeId !== undefined && this.options_.isDirty(challengeId)) this.options_.snapshot(challengeId);
    this.challengeId_ = undefined;
    for (const controller of this.controllers_.values()) {
      void controller.flush().catch(() => undefined);
      controller.dispose();
    }
    this.controllers_.clear();
  }

  private controllerFor_(challengeId: string): AutosaveController {
    const existing = this.controllers_.get(challengeId);
    if (existing) return existing;

    const controller = new AutosaveController({
      isDirty: () => this.options_.isDirty(challengeId),
      save: async ({ keepalive }) => {
        if (this.challengeId_ === challengeId && this.options_.isDirty(challengeId)) {
          this.options_.snapshot(challengeId);
        }
        await this.options_.save(challengeId, keepalive);
        this.releaseIfClean_(challengeId, controller);
      },
    });
    this.controllers_.set(challengeId, controller);
    return controller;
  }

  private releaseIfClean_(challengeId: string, controller: AutosaveController): void {
    if (challengeId === this.challengeId_ || this.controllers_.get(challengeId) !== controller) return;
    if (this.options_.isDirty(challengeId)) return;
    controller.dispose();
    this.controllers_.delete(challengeId);
  }
}
