interface CompletionSave<T> {
  value: T;
  keepalive: boolean;
  controller: AbortController;
  promise: Promise<void>;
}

/** Serializes ordinary saves, but lets an unload save replace one that may not finish. */
export default class CompletionSaves<T> {
  private readonly active_ = new Map<string, CompletionSave<T>>();

  inflight(challengeId: string): Promise<void> | undefined {
    return this.active_.get(challengeId)?.promise;
  }

  start(
    challengeId: string,
    value: T,
    keepalive: boolean,
    work: (signal: AbortSignal) => Promise<void>,
  ): boolean {
    const previous = this.active_.get(challengeId);
    if (previous && (!keepalive || (previous.keepalive && previous.value === value))) return false;

    const controller = new AbortController();
    const promise = work(controller.signal)
      .then(() => {
        if (controller.signal.aborted) throw new Error('Save was superseded');
      })
      .finally(() => {
        if (this.active_.get(challengeId)?.controller === controller) this.active_.delete(challengeId);
      });
    this.active_.set(challengeId, { value, keepalive, controller, promise });
    void promise.catch(() => undefined);
    // Best effort: abort cannot undo a write the server has already accepted.
    previous?.controller.abort();
    return true;
  }
}
