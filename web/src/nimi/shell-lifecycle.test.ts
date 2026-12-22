import type { NimiAppScope, NimiAppSessionSnapshot, NimiShellElement } from '@nimiplatform/app-shell';
import { describe, expect, it, vi } from 'vitest';
import {
  INITIAL_NIMI_SHELL_LIFECYCLE_STATE,
  reduceNimiShellLifecycleState,
  subscribeToNimiShellLifecycle,
} from './shell-lifecycle.js';

function makeScope(viewKey: string): NimiAppScope {
  const ac = new AbortController();
  return {
    client: {} as NimiAppScope['client'],
    features: {
      ai: true,
      storage: false,
      modelSettings: true,
      agentLocal: false,
      agentConfigure: false,
    } as unknown as NimiAppScope['features'],
    signal: ac.signal,
    viewKey,
  };
}

function makeSignedInSnapshot(options: {
  readonly identityViewKey?: string;
  readonly runtime?: NimiAppSessionSnapshot['runtime'];
  readonly view?: NimiAppSessionSnapshot['view'];
  readonly revoked?: boolean;
  readonly issue?: NimiAppSessionSnapshot['issue'];
} = {}): NimiAppSessionSnapshot {
  const ac = new AbortController();
  return {
    webView: null,
    pendingRevocation: false,
    identity: {
      status: 'signed-in',
      user: { displayName: 'Alex', accountId: 'acct-1' },
      viewKey: options.identityViewKey ?? 'identity-view-1',
      signal: ac.signal,
    },
    runtime: options.runtime ?? { status: 'disconnected' },
    busy: 'none',
    issue: options.issue ?? null,
    revoked: options.revoked ?? false,
    view: options.view ?? null,
  };
}

function makeSignedOutSnapshot(options: {
  readonly reason?: 'manual-disconnect' | 'signed-out';
  readonly revoked?: boolean;
  readonly issue?: NimiAppSessionSnapshot['issue'];
} = {}): NimiAppSessionSnapshot {
  return {
    webView: null,
    pendingRevocation: false,
    identity: { status: 'signed-out' },
    runtime: options.reason
      ? { status: 'disconnected', reason: options.reason }
      : { status: 'disconnected' },
    busy: 'none',
    issue: options.issue ?? null,
    revoked: options.revoked ?? false,
    view: null,
  };
}

describe('Chore planner lifecycle', () => {
  it('reads a Desktop view on mount without opening Nimi Center or replaying work', () => {
    const scope = makeScope('connection-1');
    const target = Object.assign(new EventTarget(), {
      ready: true,
      snapshot: makeSignedInSnapshot({
        runtime: { status: 'connected', scope }, view: { viewKey: scope.viewKey, scope },
      }),
      openCenter: vi.fn(),
      requireRuntime: vi.fn(),
    });
    const onCancelActiveAi = vi.fn();
    const onClearPrivateAiState = vi.fn();
    const onStateChange = vi.fn();
    const unsubscribe = subscribeToNimiShellLifecycle(
      { onCancelActiveAi, onClearPrivateAiState, onStateChange },
      { shell: target as unknown as NimiShellElement },
    );
    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({
      posture: 'connected', hasActiveScope: true, viewKey: 'connection-1',
    }));
    expect(target.openCenter).not.toHaveBeenCalled();
    expect(target.requireRuntime).not.toHaveBeenCalled();
    const publish = (snapshot: NimiAppSessionSnapshot) => {
      target.snapshot = snapshot;
      target.dispatchEvent(new CustomEvent('nimi:state-change', { detail: { snapshot } }));
    };
    publish(makeSignedInSnapshot({ runtime: { status: 'recovering' } }));
    expect(onCancelActiveAi).toHaveBeenCalledTimes(1);
    expect(onClearPrivateAiState).not.toHaveBeenCalled();
    publish(makeSignedInSnapshot({ revoked: true }));
    publish(makeSignedOutSnapshot({ revoked: true }));
    expect(onClearPrivateAiState).toHaveBeenCalledTimes(1);
    expect(onClearPrivateAiState).toHaveBeenCalledWith({ reason: 'revoked' });
    publish(makeSignedOutSnapshot({ reason: 'signed-out' }));
    expect(onClearPrivateAiState).toHaveBeenLastCalledWith({ reason: 'signed-out' });
    unsubscribe();
    publish(makeSignedOutSnapshot({ revoked: true }));
    expect(onClearPrivateAiState).toHaveBeenCalledTimes(2);
  });

  it('keeps the admitted view during a connection change without retaining the old scope', () => {
    const scope = makeScope('connection-2');
    const view = { viewKey: 'web-1', scope };
    const connected = reduceNimiShellLifecycleState(INITIAL_NIMI_SHELL_LIFECYCLE_STATE,
      makeSignedInSnapshot({ view, runtime: { status: 'connected', scope } }));
    const paused = reduceNimiShellLifecycleState(connected.state,
      makeSignedInSnapshot({ view: { ...view, scope: null }, runtime: { status: 'recovering' } }));
    expect(paused.state).toMatchObject({ viewKey: 'web-1', hasActiveScope: false, posture: 'reconnecting' });
    expect(paused.shouldCancelActiveAi).toBe(true);
    expect(paused.shouldClearPrivateAiState).toBe(false);
    const switched = reduceNimiShellLifecycleState(paused.state, makeSignedInSnapshot({
      identityViewKey: 'identity-view-2', view, runtime: { status: 'connected', scope },
    }));
    expect(switched.shouldClearPrivateAiState).toBe(true);
    expect(switched.clearReason).toBe('session-changed');
    const revoked = reduceNimiShellLifecycleState(paused.state, makeSignedOutSnapshot({ revoked: true }));
    expect(revoked.state).toMatchObject({ posture: 'revoked', viewKey: null, hasActiveScope: false });
    expect(revoked.shouldClearPrivateAiState).toBe(true);
    const signedOut = reduceNimiShellLifecycleState(revoked.state, makeSignedOutSnapshot());
    expect(signedOut.state).toMatchObject({ posture: 'signed-out', revocationLatched: false });
  });
});
