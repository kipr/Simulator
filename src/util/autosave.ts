/**
 * Shared autosave for the challenge pages.
 *
 * `markDirty()` saves once changes pause for 3 seconds, or after at most
 * 60 seconds of continuous changes. `flush()` saves immediately and resolves
 * when that save — and one trailing save, if something changed while it was
 * in flight — has been confirmed. Nothing is sent when all edits are confirmed.
 * Hiding or closing the page flushes with `keepalive`. A failed save stays
 * dirty and retries after 5 seconds, 15 seconds, then every 60 seconds.
 */

const DEFAULT_IDLE_MS = 3 * 1000;
const DEFAULT_MAX_WAIT_MS = 60_000;
const DEFAULT_RETRY_DELAYS_MS = [5000, 15_000, 60_000];
/** Stop a runaway chain; the idle timer picks up anything still unsaved. */
const MAX_CHAINED_SAVES = 8;

export interface AutosaveSaveOptions {
  keepalive: boolean;
}

export interface AutosaveControllerOptions {
  /** Persist the current value. Reject when the server does not confirm. */
  save: (options: AutosaveSaveOptions) => Promise<void>;
  /**
   * When provided, this gates new saves; keepalive can also resend an unconfirmed save.
   * After a successful save it must return false unless a newer edit landed.
   * When omitted, dirtiness is tracked from `markDirty()` calls.
   */
  isDirty?: () => boolean;
  idleMs?: number;
  maxWaitMs?: number;
  retryDelaysMs?: number[];
}

interface SaveRun {
  keepalive: boolean;
  generation: number;
  promise: Promise<void>;
  resolve: (replacement?: Promise<void>) => void;
}

export class AutosaveController {
  private readonly save_: AutosaveControllerOptions['save'];
  private readonly isDirtyFn_: (() => boolean) | undefined;
  private readonly idleMs_: number;
  private readonly maxWaitMs_: number;
  private readonly retryDelaysMs_: number[];

  private generation_ = 0;
  private savedGeneration_ = 0;
  private failureCount_ = 0;
  private disposed_ = false;
  private idleTimer_: ReturnType<typeof setTimeout> | undefined;
  private maxTimer_: ReturnType<typeof setTimeout> | undefined;
  private retryTimer_: ReturnType<typeof setTimeout> | undefined;
  private inFlight_: SaveRun | undefined;

  private readonly onVisibility_ = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      void this.flush({ keepalive: true }).catch(() => undefined);
    }
  };

  private readonly onPageHide_ = (): void => {
    void this.flush({ keepalive: true }).catch(() => undefined);
  };

  constructor(options: AutosaveControllerOptions) {
    this.save_ = options.save;
    this.isDirtyFn_ = options.isDirty;
    this.idleMs_ = options.idleMs ?? DEFAULT_IDLE_MS;
    this.maxWaitMs_ = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.retryDelaysMs_ = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility_);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.onPageHide_);
    }
  }

  /** Schedule a save after the idle delay, bounded by the maximum wait. */
  markDirty(): void {
    if (this.disposed_) return;
    this.generation_ += 1;
    this.schedule_();
  }

  /**
   * Save now if anything changed. Resolves when the server has confirmed the
   * latest value, including a trailing save for edits that landed in flight.
   * A keepalive flush can supersede an unconfirmed save without waiting for it.
   */
  flush(options?: { keepalive?: boolean }): Promise<void> {
    if (this.disposed_) return Promise.resolve();
    return this.requestSave_(options?.keepalive ?? false);
  }

  /** Drop timers and page listeners. An in-flight save is left to finish. */
  dispose(): void {
    this.disposed_ = true;
    this.clearSchedule_();
    this.clearRetry_();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility_);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.onPageHide_);
    }
  }

  private shouldPersist_(): boolean {
    if (this.isDirtyFn_) return this.isDirtyFn_();
    return this.generation_ !== this.savedGeneration_;
  }

  private schedule_(): void {
    if (this.disposed_) return;
    if (this.idleTimer_ !== undefined) clearTimeout(this.idleTimer_);
    this.idleTimer_ = setTimeout(() => {
      this.idleTimer_ = undefined;
      void this.requestSave_(false).catch(() => undefined);
    }, this.idleMs_);
    if (this.maxTimer_ === undefined) {
      this.maxTimer_ = setTimeout(() => {
        this.maxTimer_ = undefined;
        void this.requestSave_(false).catch(() => undefined);
      }, this.maxWaitMs_);
    }
  }

  private clearSchedule_(): void {
    if (this.idleTimer_ !== undefined) {
      clearTimeout(this.idleTimer_);
      this.idleTimer_ = undefined;
    }
    if (this.maxTimer_ !== undefined) {
      clearTimeout(this.maxTimer_);
      this.maxTimer_ = undefined;
    }
  }

  private clearRetry_(): void {
    if (this.retryTimer_ !== undefined) {
      clearTimeout(this.retryTimer_);
      this.retryTimer_ = undefined;
    }
  }

  private scheduleRetry_(): void {
    if (this.disposed_) return;
    const index = Math.min(this.failureCount_, this.retryDelaysMs_.length - 1);
    const delay = this.retryDelaysMs_[index];
    this.failureCount_ += 1;
    this.clearRetry_();
    this.retryTimer_ = setTimeout(() => {
      this.retryTimer_ = undefined;
      void this.requestSave_(false).catch(() => undefined);
    }, delay);
  }

  private requestSave_(keepalive: boolean): Promise<void> {
    const previous = this.inFlight_;
    if (previous) {
      if (!keepalive) return previous.promise;
      const newerEdits = this.isDirtyFn_ ? this.isDirtyFn_() : this.generation_ !== previous.generation;
      if (previous.keepalive && !newerEdits) return previous.promise;
      // An unconfirmed normal request may be canceled on unload, even without newer edits.
    } else if (!this.shouldPersist_()) {
      return Promise.resolve();
    }

    this.clearSchedule_();
    this.clearRetry_();
    let resolve!: SaveRun['resolve'];
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const run: SaveRun = { keepalive, generation: this.generation_, promise, resolve };
    this.inFlight_ = run;
    // Existing flush callers wait for the replacement, not the superseded request.
    previous?.resolve(promise);
    void this.persist_(run).then(() => resolve(), reject);
    return promise;
  }

  private async persist_(run: SaveRun): Promise<void> {
    try {
      for (let chained = 0; chained < MAX_CHAINED_SAVES; chained += 1) {
        run.generation = this.generation_;
        try {
          await this.save_({ keepalive: run.keepalive });
        } catch (error) {
          if (this.inFlight_ !== run) return;
          this.scheduleRetry_();
          throw error;
        }
        if (this.inFlight_ !== run) return;
        this.failureCount_ = 0;
        this.savedGeneration_ = run.generation;
        if (!this.shouldPersist_()) return;
      }
      this.schedule_();
    } finally {
      if (this.inFlight_ === run) this.inFlight_ = undefined;
    }
  }
}

export default AutosaveController;
