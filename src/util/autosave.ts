/**
 * Shared autosave for the challenge pages.
 *
 * `markDirty()` saves once changes pause for 3 seconds, or after at most
 * 60 seconds of continuous changes. `flush()` saves immediately and resolves
 * when that save — and one trailing save, if something changed while it was
 * in flight — has been confirmed. Nothing is sent when there is nothing new.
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
   * When provided, a request is sent only while this returns true.
   * After a successful save it must return false unless a newer edit landed.
   * When omitted, dirtiness is tracked from `markDirty()` calls.
   */
  isDirty?: () => boolean;
  idleMs?: number;
  maxWaitMs?: number;
  retryDelaysMs?: number[];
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
  private saving_ = false;
  private disposed_ = false;
  private followUpKeepalive_ = false;
  private idleTimer_: ReturnType<typeof setTimeout> | undefined;
  private maxTimer_: ReturnType<typeof setTimeout> | undefined;
  private retryTimer_: ReturnType<typeof setTimeout> | undefined;
  private inFlight_: Promise<void> | undefined;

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
   * latest value, including a save that was already in flight and a single
   * trailing save for edits that landed during it.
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
    if (this.saving_) {
      if (keepalive) this.followUpKeepalive_ = true;
      return this.inFlight_ ?? Promise.resolve();
    }
    if (!this.shouldPersist_()) return Promise.resolve();
    this.clearSchedule_();
    this.clearRetry_();
    const run = this.persist_(keepalive);
    this.inFlight_ = run;
    return run;
  }

  private async persist_(initialKeepalive: boolean): Promise<void> {
    this.saving_ = true;
    let chained = 0;
    let pendingKeepaliveUpgrade = false;
    let keepalive = initialKeepalive;
    try {
      for (;;) {
        const dirty = this.shouldPersist_();
        if (!dirty && !pendingKeepaliveUpgrade) return;
        if (chained >= MAX_CHAINED_SAVES) {
          this.schedule_();
          return;
        }
        chained += 1;
        const generationAtStart = this.generation_;
        const sentKeepalive = keepalive || pendingKeepaliveUpgrade;
        pendingKeepaliveUpgrade = false;
        try {
          await this.save_({ keepalive: sentKeepalive });
        } catch (error) {
          this.scheduleRetry_();
          throw error;
        }
        this.failureCount_ = 0;
        if (this.isDirtyFn_ === undefined && this.generation_ === generationAtStart) {
          this.savedGeneration_ = generationAtStart;
        }
        if (this.followUpKeepalive_ && !sentKeepalive) pendingKeepaliveUpgrade = true;
        this.followUpKeepalive_ = false;
        if (!this.shouldPersist_() && !pendingKeepaliveUpgrade) return;
        keepalive = sentKeepalive || pendingKeepaliveUpgrade;
      }
    } finally {
      this.saving_ = false;
      this.inFlight_ = undefined;
    }
  }
}

export default AutosaveController;
