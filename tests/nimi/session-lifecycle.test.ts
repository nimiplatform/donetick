import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runSerializedForPath, writeFileAtomically } from '../../src-electron/backend.ts';
import {
  createElectronSessionLifecycleController,
  type ManagedElectronBackend,
  type ManagedElectronWindow,
} from '../../src-electron/session-lifecycle.ts';

function createFakeBackend(options: { readonly deferStopExit?: boolean } = {}) {
  let resolveExit!: () => void;
  const exitGate = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  if (!options.deferStopExit) {
    resolveExit();
  }
  const stop = vi.fn();
  const stopAndWait = vi.fn(async () => {
    stop();
    await exitGate;
  });
  const instance: ManagedElectronBackend = { stop, stopAndWait };
  return { instance, stop, stopAndWait, resolveExit };
}

describe('Electron main-process session invalidation lifecycle', () => {
  it('unconditionally stops backend, destroys windows, and recreates fresh backend+window even when cause.retryable is true', async () => {
    const firstBackend = createFakeBackend();
    const secondBackend = createFakeBackend();
    const startBackend = vi
      .fn<() => ManagedElectronBackend>()
      .mockReturnValueOnce(firstBackend.instance)
      .mockReturnValueOnce(secondBackend.instance);

    const win1Destroy = vi.fn();
    const win2Destroy = vi.fn();
    let windows: ManagedElectronWindow[] = [{ destroy: win1Destroy }, { destroy: win2Destroy }];
    let sawResettingDuringCreate = false;

    const controller = createElectronSessionLifecycleController({
      startBackend,
      getAllWindows: () => windows,
      createMainWindow: async () => {
        sawResettingDuringCreate = controller.isResettingRenderer();
        windows = [{ destroy: vi.fn() }];
      },
    });

    expect(controller.ensureBackend()).toBe(firstBackend.instance);

    // Retryable cause MUST NOT be retained or skipped.
    await controller.handleSessionInvalidated({
      retryable: true,
      reasonCode: 'LOCAL_APP_SESSION_TEMPORARILY_UNAVAILABLE',
    });

    expect(firstBackend.stop).toHaveBeenCalled();
    expect(firstBackend.stopAndWait).toHaveBeenCalledTimes(1);
    expect(win1Destroy).toHaveBeenCalledTimes(1);
    expect(win2Destroy).toHaveBeenCalledTimes(1);
    expect(sawResettingDuringCreate).toBe(true);
    expect(controller.isResettingRenderer()).toBe(false);
    expect(startBackend).toHaveBeenCalledTimes(2);
    expect(controller.getBackend()).toBe(secondBackend.instance);
  });

  it('unconditionally tears down backend and windows on non-retryable invalidation', async () => {
    const firstBackend = createFakeBackend();
    const secondBackend = createFakeBackend();
    const startBackend = vi
      .fn<() => ManagedElectronBackend>()
      .mockReturnValueOnce(firstBackend.instance)
      .mockReturnValueOnce(secondBackend.instance);

    const winDestroy = vi.fn();
    const createMainWindow = vi.fn(async () => undefined);

    const controller = createElectronSessionLifecycleController({
      startBackend,
      getAllWindows: () => [{ destroy: winDestroy }],
      createMainWindow,
    });

    controller.ensureBackend();
    await controller.handleSessionInvalidated({ retryable: false, reasonCode: 'SESSION_REVOKED' });

    expect(firstBackend.stop).toHaveBeenCalled();
    expect(winDestroy).toHaveBeenCalledTimes(1);
    expect(startBackend).toHaveBeenCalledTimes(2);
    expect(createMainWindow).toHaveBeenCalledTimes(1);
  });

  it('still stops active backend cleanly when no windows are open without creating an unwanted window', async () => {
    const firstBackend = createFakeBackend();
    const startBackend = vi.fn(() => firstBackend.instance);
    const createMainWindow = vi.fn(async () => undefined);

    const controller = createElectronSessionLifecycleController({
      startBackend,
      getAllWindows: () => [],
      createMainWindow,
    });

    controller.ensureBackend();
    await controller.handleSessionInvalidated({ retryable: true });

    expect(firstBackend.stop).toHaveBeenCalled();
    expect(firstBackend.stopAndWait).toHaveBeenCalledTimes(1);
    expect(controller.getBackend()).toBeUndefined();
    expect(createMainWindow).not.toHaveBeenCalled();
    expect(startBackend).toHaveBeenCalledTimes(1);
  });

  it('coalesces overlapping invalidations so only one fresh backend and window are created after the old backend exits', async () => {
    const firstBackend = createFakeBackend({ deferStopExit: true });
    const secondBackend = createFakeBackend();
    const startBackend = vi
      .fn<() => ManagedElectronBackend>()
      .mockReturnValueOnce(firstBackend.instance)
      .mockReturnValueOnce(secondBackend.instance);

    const winDestroy = vi.fn();
    let windows: ManagedElectronWindow[] = [{ destroy: () => { winDestroy(); windows = []; } }];
    const createMainWindow = vi.fn(async () => {
      windows = [{ destroy: vi.fn() }];
    });

    const controller = createElectronSessionLifecycleController({
      startBackend,
      getAllWindows: () => windows,
      createMainWindow,
    });

    controller.ensureBackend();

    const firstReset = controller.handleSessionInvalidated({ retryable: true });
    // Second invalidation fires while first backend is still exiting and windows is already [].
    const secondReset = controller.handleSessionInvalidated({ retryable: false });

    expect(controller.isResettingRenderer()).toBe(true);
    expect(startBackend).toHaveBeenCalledTimes(1);

    firstBackend.resolveExit();
    await Promise.all([firstReset, secondReset]);

    expect(winDestroy).toHaveBeenCalledTimes(1);
    expect(startBackend).toHaveBeenCalledTimes(2);
    expect(createMainWindow).toHaveBeenCalledTimes(1);
    expect(controller.getBackend()).toBe(secondBackend.instance);
    expect(controller.isResettingRenderer()).toBe(false);
  });

  it('cancels pending window recreation and never spawns a backend after handleBeforeQuit', async () => {
    const firstBackend = createFakeBackend({ deferStopExit: true });
    const startBackend = vi.fn(() => firstBackend.instance);
    const createMainWindow = vi.fn(async () => undefined);

    const controller = createElectronSessionLifecycleController({
      startBackend,
      getAllWindows: () => [{ destroy: vi.fn() }],
      createMainWindow,
    });

    controller.ensureBackend();
    const resetPromise = controller.handleSessionInvalidated({ retryable: true });
    controller.handleBeforeQuit();
    firstBackend.resolveExit();
    await resetPromise;

    expect(controller.isQuitting()).toBe(true);
    expect(controller.getBackend()).toBeUndefined();
    expect(controller.ensureBackend()).toBeUndefined();
    expect(startBackend).toHaveBeenCalledTimes(1);
    expect(createMainWindow).not.toHaveBeenCalled();
  });
});

describe('Per-canonical-path serialized atomic disk writes', () => {
  it('serializes concurrent writes in FIFO order and leaves zero temp files behind', async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'donetick-atomic-'));
    try {
      const target = path.join(tempDir, 'selfhosted.yaml');
      const order: string[] = [];

      const p1 = runSerializedForPath(target, async () => {
        order.push('start-1');
        await new Promise((resolve) => setTimeout(resolve, 25));
        order.push('end-1');
      });
      const p2 = runSerializedForPath(path.join(tempDir, '.', 'selfhosted.yaml'), async () => {
        order.push('start-2');
        order.push('end-2');
      });
      await Promise.all([p1, p2]);
      expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);

      await Promise.all([
        writeFileAtomically(target, 'first-version\n'),
        writeFileAtomically(target, 'second-version\n'),
        writeFileAtomically(target, 'final-version\n'),
      ]);

      expect(readFileSync(target, 'utf8')).toBe('final-version\n');
      expect(readdirSync(tempDir)).toEqual(['selfhosted.yaml']);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
