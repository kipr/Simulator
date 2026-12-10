import CompletionSaves from '../../src/state/reducer/completionSaves';
import AutosaveController from '../../src/util/autosave';
import ChallengeAutosave, { waitForCompletionSaves } from '../../src/util/challengeAutosave';

interface PageEvents {
  hide: () => void;
  pageHide: () => void;
  listenerCount: () => number;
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
    listenerCount: () => (documentListeners.get('visibilitychange')?.size ?? 0) +
      (windowListeners.get('pagehide')?.size ?? 0),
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

  it('saves once per max-wait window even when edits land during the request', async () => {
    const save = jest.fn(() => new Promise<void>(resolve => setTimeout(resolve, 200)));
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(50);
    const typing = setInterval(() => autosave.markDirty(), 100);
    await jest.advanceTimersByTimeAsync(59_949);
    expect(save).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);

    // The edit at 60,050 ms opens the next max-wait window.
    await jest.advanceTimersByTimeAsync(58_049);
    expect(save).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);

    clearInterval(typing);
    await jest.advanceTimersByTimeAsync(200);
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

  it('debounces edits made during an idle save from the last edit, not the response', async () => {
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
    await jest.advanceTimersByTimeAsync(200);
    release();
    await jest.advanceTimersByTimeAsync(2799);
    expect(save).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);
    autosave.dispose();
  });

  it('reschedules dirty edits if their idle timer elapsed during an in-flight save', async () => {
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const save = jest.fn().mockImplementationOnce(() => first).mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3000);
    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(1);

    release();
    await jest.advanceTimersByTimeAsync(2999);
    expect(save).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(2);
    autosave.dispose();
  });

  it('lets a flush joining a timer save await one immediate trailing save', async () => {
    let release!: () => void;
    const pending = () => new Promise<void>(resolve => { release = resolve; });
    const save = jest.fn().mockImplementationOnce(pending).mockImplementationOnce(pending)
      .mockResolvedValue(undefined);
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3000);
    autosave.markDirty();
    let settled = false;
    const done = autosave.flush().then(() => { settled = true; });
    expect(save).toHaveBeenCalledTimes(1);

    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);

    autosave.markDirty();
    release();
    await done;
    expect(save).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(3);
    autosave.dispose();
  });

  it('finishes a flush that joins a trailing save even after disposal', async () => {
    let release!: () => void;
    const save = jest.fn(() => new Promise<void>(resolve => { release = resolve; }));
    const autosave = new AutosaveController({ save });

    autosave.markDirty();
    const first = autosave.flush();
    autosave.markDirty();
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);

    autosave.markDirty();
    let settled = false;
    const latest = autosave.flush().then(() => { settled = true; });
    autosave.dispose();
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(3);
    expect(settled).toBe(false);

    release();
    await Promise.all([first, latest]);
    expect(settled).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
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
    events.hide();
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

  it('saves newer edits immediately on visibilitychange while a normal save is pending', async () => {
    const events = installPageEvents();
    let dirty = true;
    let confirmNormal!: () => void;
    const save = jest.fn()
      .mockImplementationOnce(() => {
        dirty = false;
        return new Promise<void>(resolve => { confirmNormal = resolve; });
      })
      .mockImplementationOnce(() => {
        dirty = false;
        return Promise.resolve();
      });
    const autosave = new AutosaveController({ save, isDirty: () => dirty });
    const done = autosave.flush();

    dirty = true;
    events.hide();
    expect(save.mock.calls).toEqual([[{ keepalive: false }], [{ keepalive: true }]]);

    await done;
    confirmNormal();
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
    autosave.dispose();
    expect(snapshot.mock.calls).toEqual([['A'], ['B']]);
  });

  it('captures the latest robot link origins before flushing pending edits on dispose', async () => {
    let dirty = true;
    let completionOrigins = 'original pose';
    let savedOrigins: string | undefined;
    const snapshot = jest.fn(() => { completionOrigins = 'dragged pose'; });
    const save = jest.fn(async () => {
      dirty = false;
      savedOrigins = completionOrigins;
    });
    const autosave = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot, save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();

    autosave.dispose();
    expect(snapshot.mock.calls).toEqual([['A']]);
    expect(save.mock.calls).toEqual([['A', false]]);
    expect(savedOrigins).toBe('dragged pose');

    await jest.advanceTimersByTimeAsync(3000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('retries a failed unmount flush and releases its listeners when confirmed', async () => {
    const events = installPageEvents();
    let dirty = true;
    const snapshot = jest.fn();
    const save = jest.fn(async () => { dirty = false; })
      .mockRejectedValueOnce(new Error('offline'));
    const autosave = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot, save });

    autosave.markDirty();
    autosave.dispose();
    await jest.advanceTimersByTimeAsync(4999);
    expect(save.mock.calls).toEqual([['A', false]]);
    expect(events.listenerCount()).toBe(2);

    await jest.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([['A', false], ['A', false]]);
    expect(dirty).toBe(false);
    expect(snapshot.mock.calls).toEqual([['A']]);
    expect(events.listenerCount()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('uses the reopened page to snapshot a drag before a pending retry saves it', async () => {
    const events = installPageEvents();
    let dirty = true;
    let scenePose = 'original pose';
    let completionPose: string;
    const savedPoses: string[] = [];
    const oldSnapshot = jest.fn(() => { completionPose = scenePose; });
    const oldSave = jest.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async () => {
      savedPoses.push(completionPose);
      dirty = false;
    });
    const original = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot: oldSnapshot, save: oldSave });
    original.dispose();
    await jest.advanceTimersByTimeAsync(3000);

    const newSnapshot = jest.fn(() => { completionPose = scenePose; });
    const newSave = jest.fn(async () => {
      savedPoses.push(completionPose);
      dirty = false;
    });
    const reopened = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot: newSnapshot, save: newSave });
    scenePose = 'dragged pose';
    reopened.markDirty();
    await jest.advanceTimersByTimeAsync(2000); // The original retry is due before the new debounce.

    expect(savedPoses).toEqual(['dragged pose']);
    expect(oldSnapshot).toHaveBeenCalledTimes(1);
    expect(oldSave).toHaveBeenCalledTimes(1);
    expect(newSnapshot).toHaveBeenCalledTimes(1);
    expect(newSave).toHaveBeenCalledTimes(1);
    expect(events.listenerCount()).toBe(2);
    reopened.dispose();
    expect(events.listenerCount()).toBe(0);
  });

  it('snapshots a reopened page for the trailing save if the unmount write is still in flight', async () => {
    let dirty = true;
    let confirmUnmount!: () => void;
    const originalSave = jest.fn(() => {
      dirty = false;
      return new Promise<void>(resolve => { confirmUnmount = resolve; });
    });
    const original = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot: jest.fn(), save: originalSave });
    original.dispose();

    const snapshot = jest.fn();
    const save = jest.fn(async () => { dirty = false; });
    const reopened = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot, save });
    dirty = true;
    reopened.markDirty();
    confirmUnmount();
    await jest.advanceTimersByTimeAsync(0);

    expect(originalSave.mock.calls).toEqual([['A', false]]);
    expect(snapshot.mock.calls).toEqual([['A']]);
    expect(save.mock.calls).toEqual([['A', false]]);
    reopened.dispose();
  });

  it('keeps normal and limited completions with the same ID independent', async () => {
    let normalDirty = true;
    const normalSave = jest.fn(async () => { normalDirty = false; })
      .mockRejectedValueOnce(new Error('offline'));
    const normal = new ChallengeAutosave('A', { isDirty: () => normalDirty, snapshot: jest.fn(), save: normalSave });
    normal.dispose();

    let limitedDirty = true;
    const limitedSave = jest.fn(async () => { limitedDirty = false; });
    const limited = new ChallengeAutosave('A', {
      kind: 'limited', isDirty: () => limitedDirty, snapshot: jest.fn(), save: limitedSave,
    });
    await limited.flush();
    expect(limitedSave.mock.calls).toEqual([['A', false]]);
    expect(normalSave.mock.calls).toEqual([['A', false]]);

    await jest.advanceTimersByTimeAsync(5000);
    expect(normalSave.mock.calls).toEqual([['A', false], ['A', false]]);
    expect(limitedSave).toHaveBeenCalledTimes(1);
    limited.dispose();
  });

  it('releases an unmounted controller if a retry finds no remaining edits', async () => {
    const events = installPageEvents();
    let dirty = true;
    const save = jest.fn().mockRejectedValue(new Error('offline'));
    const autosave = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot: jest.fn(), save });

    autosave.dispose();
    await jest.advanceTimersByTimeAsync(0);
    dirty = false;
    await jest.advanceTimersByTimeAsync(5000);

    expect(save).toHaveBeenCalledTimes(1);
    expect(events.listenerCount()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('can replace an unconfirmed unmount flush with keepalive on pagehide', async () => {
    const events = installPageEvents();
    let dirty = true;
    let rejectNormal!: (error: Error) => void;
    const save = jest.fn(async () => undefined).mockImplementationOnce(() => {
      dirty = false; // A Saving record is not dirty, but still needs confirmation.
      return new Promise<void>((_, reject) => { rejectNormal = reject; });
    });
    const autosave = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot: jest.fn(), save });

    autosave.dispose();
    events.pageHide();
    expect(save.mock.calls).toEqual([['A', false], ['A', true]]);

    await jest.advanceTimersByTimeAsync(0);
    expect(events.listenerCount()).toBe(0);
    rejectNormal(new Error('normal fetch aborted'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('captures the outgoing pose on dispose even when the save must wait', async () => {
    let dirty = true;
    let sceneOrigins = 'original pose';
    let completionOrigins = sceneOrigins;
    const sentOrigins: string[] = [];
    const snapshot = jest.fn(() => { completionOrigins = sceneOrigins; });
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const save = jest.fn(() => {
      dirty = false;
      sentOrigins.push(completionOrigins);
      return sentOrigins.length === 1 ? first : Promise.resolve();
    });
    const autosave = new ChallengeAutosave('A', { isDirty: () => dirty, snapshot, save });

    autosave.markDirty();
    await jest.advanceTimersByTimeAsync(3000);
    expect(sentOrigins).toEqual(['original pose']);

    sceneOrigins = 'dragged pose';
    dirty = true;
    autosave.markDirty();
    autosave.dispose();
    expect(sentOrigins).toEqual(['original pose']);

    sceneOrigins = 'next page pose';
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(sentOrigins).toEqual(['original pose', 'dragged pose']);
    expect(snapshot.mock.calls).toEqual([['A'], ['A']]);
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

  it.each(['succeeds', 'fails'])('retries an outgoing keepalive failure after the superseded save %s', async outcome => {
    const { pageHide } = installPageEvents();
    const saves = new CompletionSaves<string>();
    let dirty = true;
    let settleFirst!: () => void;
    const first = new Promise<void>((resolve, reject) => {
      settleFirst = outcome === 'succeeds' ? resolve : () => reject(new Error('superseded write failed'));
    });
    let rejectReplacement!: (error: Error) => void;
    const replacement = new Promise<void>((_, reject) => { rejectReplacement = reject; });
    const write = jest.fn(() => Promise.resolve()).mockReturnValueOnce(first).mockReturnValueOnce(replacement);
    const save = jest.fn((id: string, keepalive: boolean) => {
      saves.start(id, 'code', keepalive, write, async (pending, isCurrent) => {
        dirty = false;
        try {
          await pending;
        } catch (error) {
          if (isCurrent()) dirty = true;
          throw error;
        }
      });
      return waitForCompletionSaves(() => saves.inflight(id));
    });
    const autosave = new ChallengeAutosave('A', { isDirty: id => id === 'A' && dirty, snapshot: jest.fn(), save });

    autosave.switchChallenge('B');
    pageHide();
    expect(save.mock.calls).toEqual([['A', false], ['A', true]]);

    settleFirst();
    await jest.advanceTimersByTimeAsync(0);
    rejectReplacement(new Error('keepalive failed'));
    await jest.advanceTimersByTimeAsync(4999);
    expect(dirty).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([['A', false], ['A', true], ['A', false]]);
    expect(dirty).toBe(false);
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
