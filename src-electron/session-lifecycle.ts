export interface ManagedElectronBackend {
  stop(): void;
  stopAndWait(timeoutMs?: number): Promise<void>;
}

export interface ManagedElectronWindow {
  destroy(): void;
}

export interface ElectronSessionLifecycleDeps<TBackend extends ManagedElectronBackend> {
  readonly startBackend: () => TBackend;
  readonly getAllWindows: () => readonly ManagedElectronWindow[];
  readonly createMainWindow: () => Promise<void>;
  readonly onResetError?: (error: unknown) => void;
  readonly stopTimeoutMs?: number;
}

export interface ElectronSessionLifecycleController<TBackend extends ManagedElectronBackend> {
  ensureBackend(): TBackend | undefined;
  getBackend(): TBackend | undefined;
  isQuitting(): boolean;
  isResettingRenderer(): boolean;
  handleSessionInvalidated(_cause?: unknown): Promise<void>;
  handleBeforeQuit(): void;
}

/**
 * Coordinates Electron main-process session invalidation and companion backend
 * teardown. Session invalidation is strictly unconditional: `cause.retryable`
 * is never inspected or used to retain an invalidated session, window, or
 * companion backend instance.
 */
export function createElectronSessionLifecycleController<TBackend extends ManagedElectronBackend>(
  deps: ElectronSessionLifecycleDeps<TBackend>,
): ElectronSessionLifecycleController<TBackend> {
  let backend: TBackend | undefined;
  let quitting = false;
  let activeResets = 0;
  let resetEpoch = 0;
  let pendingWindowRecreation = false;
  let lastStopPromise: Promise<void> = Promise.resolve();

  const stopActiveBackend = (): Promise<void> => {
    const previous = backend;
    backend = undefined;
    if (!previous) {
      return lastStopPromise;
    }
    previous.stop();
    const wait = previous.stopAndWait(deps.stopTimeoutMs).catch(() => undefined);
    lastStopPromise = lastStopPromise.then(() => wait, () => wait);
    return lastStopPromise;
  };

  const ensureBackend = (): TBackend | undefined => {
    if (quitting) {
      return undefined;
    }
    if (!backend) {
      backend = deps.startBackend();
    }
    return backend;
  };

  const handleSessionInvalidated = async (_cause?: unknown): Promise<void> => {
    resetEpoch += 1;
    const epoch = resetEpoch;
    const waitForStop = stopActiveBackend();
    const windows = deps.getAllWindows();

    if (quitting) {
      pendingWindowRecreation = false;
      await waitForStop;
      return;
    }

    const shouldRecreateWindow = windows.length > 0 || pendingWindowRecreation;
    if (!shouldRecreateWindow) {
      await waitForStop;
      return;
    }

    pendingWindowRecreation = true;
    activeResets += 1;
    try {
      for (const win of windows) {
        win.destroy();
      }
      await waitForStop;
      if (quitting || epoch !== resetEpoch) {
        return;
      }
      pendingWindowRecreation = false;
      ensureBackend();
      await deps.createMainWindow();
    } catch (error) {
      if (!quitting && epoch === resetEpoch) {
        pendingWindowRecreation = false;
        deps.onResetError?.(error);
      }
    } finally {
      activeResets = Math.max(0, activeResets - 1);
    }
  };

  const handleBeforeQuit = (): void => {
    quitting = true;
    resetEpoch += 1;
    pendingWindowRecreation = false;
    void stopActiveBackend();
  };

  return {
    ensureBackend,
    getBackend: () => backend,
    isQuitting: () => quitting,
    isResettingRenderer: () => activeResets > 0,
    handleSessionInvalidated,
    handleBeforeQuit,
  };
}
