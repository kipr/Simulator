import AutosaveController from '../../src/util/autosave';
import ChallengeAutosave from '../../src/util/challengeAutosave';

interface PageEvents {
  hide: () => void;
  pageHide: () => void;
}

function installPageEvents(): PageEvents {
  const documentListeners = new Map<string, Set<() => void>>();
  const windowListeners = new Map<string, Set<() => void>>();
  const add = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type)!.add(fn);
  };
  const remove = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    map.get(type)?.delete(fn);
  };
  const doc = {
    visibilityState: 'visible',
    addEventListener: (type: string, fn: () => void) => add(documentListeners, type, fn),
    removeEventListener: (type: string, fn: () => void) => remove(documentListeners, type, fn),
  };
  const win = {
    addEventListener: (type: string, fn: () => void) => add(windowListeners, type, fn),
    removeEventListener: (type: string, fn: () => void) => remove(windowListeners, type, fn),
  };
  (global as unknown as { document: typeof doc; window: typeof win }).document = doc;
  (global as unknown as { document: typeof doc; window: typeof win }).window = win;
  return {
    hide: () => {
      doc.visibilityState = 'hidden';
      documentListeners.get('visibilitychange')?.forEach(fn => fn());
    },
    pageHide: () => {
      windowListeners.get('pagehide')?.forEach(fn => fn());
    },
  };
}

function removePageEvents(): void {
  delete (global as { document?: unknown }).document;
  delete (global as { window?: unknown }).window;
}

describe('AutosaveController', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    removePageEvents();
  });

  it('saves 3 seconds after changes stop', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(2999);
    expect(save).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ keepalive: false });

    autosave.dispose();
  });

  it('saves after 60 seconds of continuous changes', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    let elapsed = 0;
    while (elapsed + 2500 < 60_000) {
      await jest.advanceTimersByTimeAsync(2500);
      elapsed += 2500;
      autosave.markDirty();
    }
    expect(save).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(60_000 - elapsed);
    expect(save).toHaveBeenCalledTimes(1);

    autosave.dispose();
  });

  it('does not send a request when nothing changed', async () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const clean = new AutosaveController({ save, isDirty: () => false });

    clean.markDirty();
    await jest.advanceTimersByTimeAsync(10_000);
    await clean.flush();
    expect(save).not.toHaveBeenCalled();
    clean.dispose();

    let dirty = true;
    const tracked = jest.fn(async () => {
      dirty = false;
    });
    const autosave = new AutosaveController({
      save: tracked,
      isDirty: () => dirty,
    });
    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3 * 1000);
    expect(tracked).toHaveBeenCalledTimes(1);
    await autosave.flush();
    expect(tracked).toHaveBeenCalledTimes(1);
    autosave.dispose();
  });

  it('saves exactly once more when a save is requested while one is in flight', async () => {
    let release!: () => void;
    const first = new Promise<void>(resolve => {
      release = resolve;
    });
    const save = jest.fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3 * 1000);
    expect(save).toHaveBeenCalledTimes(1);

    autosave.markDirty();
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(2);
    autosave.dispose();
  });

  it('flush waits until the server confirms', async () => {
    let release!: () => void;
    const save = jest.fn(() => new Promise<void>(resolve => {
      release = resolve;
    }));
    const autosave = new AutosaveController({ save });
    autosave.markDirty();

    let settled = false;
    const done = autosave.flush().then(() => {
      settled = true;
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    release();
    await done;
    expect(settled).toBe(true);
    autosave.dispose();
  });

  it('retries a failed save after 5 seconds, then 15, then 60', async () => {
    const save = jest.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3 * 1000);
    expect(save).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(4999);
    expect(save).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(15_000);
    expect(save).toHaveBeenCalledTimes(3);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(4);

    await jest.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(4);

    autosave.dispose();
  });

  it('flushes with keepalive when the page is hidden or closed', async () => {
    const events = installPageEvents();
    const save = jest.fn().mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });
    autosave.markDirty();

    events.hide();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ keepalive: true });

    await jest.advanceTimersByTimeAsync(0);
    autosave.markDirty();
    events.pageHide();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ keepalive: true });

    autosave.dispose();
  });

  it('resends an unconfirmed idle save immediately on pagehide, even with no newer edits', async () => {
    const events = installPageEvents();
    let rejectNormal!: (error: Error) => void;
    let confirmKeepalive!: () => void;
    let dirty = true;
    const save = jest.fn()
      .mockImplementationOnce(() => {
        dirty = false; // A Saving record is no longer Saveable, but is still unconfirmed.
        return new Promise<void>((_, reject) => { rejectNormal = reject; });
      })
      .mockImplementationOnce(() => new Promise<void>(resolve => { confirmKeepalive = resolve; }));
    const autosave = new AutosaveController({ save, isDirty: () => dirty });
    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3000);
    const originalFlush = autosave.flush();
    expect(save.mock.calls).toEqual([[{ keepalive: false }]]);

    events.pageHide();
    events.hide();
    expect(save.mock.calls).toEqual([[{ keepalive: false }], [{ keepalive: true }]]);

    confirmKeepalive();
    await originalFlush;
    rejectNormal(new Error('normal fetch aborted'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
    autosave.dispose();
  });

  it('sends newer edits immediately even if a previous keepalive save is pending', async () => {
    const events = installPageEvents();
    let value = 'first';
    let confirmFirst!: () => void;
    let confirmLatest!: () => void;
    const sent: string[] = [];
    const save = jest.fn()
      .mockImplementationOnce(() => {
        sent.push(value);
        return new Promise<void>(resolve => { confirmFirst = resolve; });
      })
      .mockImplementationOnce(() => {
        sent.push(value);
        return new Promise<void>(resolve => { confirmLatest = resolve; });
      });
    const autosave = new AutosaveController({ save });
    autosave.markDirty();
    events.hide();

    value = 'latest';
    autosave.markDirty();
    events.pageHide();
    expect(sent).toEqual(['first', 'latest']);
    expect(save.mock.calls).toEqual([[{ keepalive: true }], [{ keepalive: true }]]);

    const done = autosave.flush();
    confirmFirst();
    confirmLatest();
    await done;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(save).toHaveBeenCalledTimes(2);
    autosave.dispose();
  });
});

describe('ChallengeAutosave', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    removePageEvents();
  });

  it('flushes the outgoing challenge before the debounce and leaves the next one independent', async () => {
    const dirty = new Set(['A']);
    const snapshot = jest.fn();
    const save = jest.fn(async (id: string) => { dirty.delete(id); });
    const autosave = new ChallengeAutosave('A', { isDirty: id => dirty.has(id), snapshot, save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();

    autosave.switchChallenge('B');
    expect(save.mock.calls).toEqual([['A', false]]);
    expect(snapshot.mock.calls).toEqual([['A']]);
    await jest.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(1);

    dirty.add('B');
    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(2999);
    expect(save).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([['A', false], ['B', false]]);
    expect(snapshot.mock.calls).toEqual([['A'], ['B']]);
    autosave.dispose();
  });

  it('finishes a trailing edit for the outgoing challenge without snapshotting the new scene', async () => {
    const dirty = new Set(['A']);
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const snapshot = jest.fn();
    const save = jest.fn((id: string) => {
      dirty.delete(id);
      return Promise.resolve();
    }).mockImplementationOnce(id => {
      dirty.delete(id);
      return first;
    });
    const autosave = new ChallengeAutosave('A', { isDirty: id => dirty.has(id), snapshot, save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3000);
    expect(save.mock.calls).toEqual([['A', false]]);

    dirty.add('A');
    autosave.markDirty();
    autosave.switchChallenge('B');
    expect(save).toHaveBeenCalledTimes(1);
    expect(snapshot.mock.calls).toEqual([['A'], ['A']]);

    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([['A', false], ['A', false]]);
    expect(snapshot.mock.calls).toEqual([['A'], ['A']]);
    expect(dirty.size).toBe(0);
    autosave.dispose();
  });

  it('keeps a failed outgoing save eligible for retry after switching challenges', async () => {
    const dirty = new Set(['A']);
    const snapshot = jest.fn();
    const save = jest.fn(async (id: string) => { dirty.delete(id); })
      .mockRejectedValueOnce(new Error('offline'));
    const autosave = new ChallengeAutosave('A', { isDirty: id => dirty.has(id), snapshot, save });

    autosave.markDirty();
    autosave.switchChallenge('B');
    await jest.advanceTimersByTimeAsync(4999);
    expect(save.mock.calls).toEqual([['A', false]]);
    await jest.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([['A', false], ['A', false]]);
    expect(snapshot.mock.calls).toEqual([['A']]);
    expect(dirty.size).toBe(0);
    autosave.dispose();
  });
});
