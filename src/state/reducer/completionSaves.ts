interface CompletionSave<T> {
  value: T;
  keepalive: boolean;
  promise: Promise<void>;
}

export const COMPLETION_WRITE_TIMEOUT_MS = 15_000;

type WriteMode = 'initial' | 'replacement' | 'reconcile';
type Write = (mode: WriteMode, signal: AbortSignal) => Promise<void> | undefined;

function writeWithDeadline(write: Write, mode: WriteMode): Promise<void> | undefined {
  const controller = new AbortController();
  const pending = write(mode, controller.signal);
  if (pending === undefined) return;

  // Bound the wait even if the write is still waiting for auth and hasn't reached fetch.
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      const error = new Error('Challenge completion save timed out');
      controller.abort(error);
      reject(error);
    }, COMPLETION_WRITE_TIMEOUT_MS);
  });
  return Promise.race([pending, deadline]).finally(() => clearTimeout(timeout));
}

/** Serializes saves unless a keepalive replacement can start immediately. */
export default class CompletionSaves<T> {
  private readonly active_ = new Map<string, CompletionSave<T>>();

  inflight(challengeId: string): Promise<void> | undefined {
    return this.active_.get(challengeId)?.promise;
  }

  start(
    challengeId: string,
    value: T,
    keepalive: boolean,
    write: Write,
    finish: (pending: Promise<void>, isCurrent: () => boolean) => Promise<void> = pending => pending,
  ): boolean {
    const previous = this.active_.get(challengeId);
    if (previous && (!keepalive || (previous.keepalive && previous.value === value))) return false;

    // If the new request can't start as keepalive, leave the active save alone.
    const pending = writeWithDeadline(write, previous ? 'replacement' : 'initial');
    if (pending === undefined) return false;
    const isCurrent = () => this.active_.get(challengeId)?.promise === promise;
    const confirm = async () => {
      try {
        await pending;
      } finally {
        // Wait through the entire chain (bounded by the writes' deadlines), even if this
        // request failed or was itself replaced.
        if (previous) await previous.promise.catch(() => undefined);
      }
      if (isCurrent() && previous && previous.value !== value) {
        // The first keepalive copy may have committed before an older write. Reassert it now;
        // a timed-out write may still have reached the server.
        await writeWithDeadline(write, 'reconcile');
      }
    };
    const promise: Promise<void> = finish(confirm(), isCurrent).finally(() => {
      if (isCurrent()) this.active_.delete(challengeId);
    });
    this.active_.set(challengeId, { value, keepalive, promise });
    void promise.catch(() => undefined);
    return true;
  }
}
