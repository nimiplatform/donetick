import type { NimiAppScope, NimiAppSessionSnapshot, NimiShellElement } from '@nimiplatform/app-shell';
import { describe, expect, it, vi } from 'vitest';
import {
  INITIAL_NIMI_SHELL_LIFECYCLE_STATE,
  REVOCATION_REASON_CODES,
  reduceNimiShellLifecycleState,
  resolveShellViewKey,
  subscribeToNimiShellLifecycle,
} from './shell-lifecycle.ts';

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
  readonly webView?: NimiAppSessionSnapshot['webView'];
  readonly pendingRevocation?: boolean;
  readonly issue?: NimiAppSessionSnapshot['issue'];
} = {}): NimiAppSessionSnapshot {
  const ac = new AbortController();
  return {
    identity: {
      status: 'signed-in',
      user: { displayName: 'Alex', accountId: 'acct-1' },
      viewKey: options.identityViewKey ?? 'identity-view-1',
      signal: ac.signal,
    },
    runtime: options.runtime ?? { status: 'disconnected' },
    busy: 'none',
    issue: options.issue ?? null,
    pendingRevocation: options.pendingRevocation ?? false,
    webView: options.webView ?? null,
  };
}

function makeSignedOutSnapshot(options: {
  readonly reason?: 'manual-disconnect' | 'signed-out';
  readonly pendingRevocation?: boolean;
  readonly issue?: NimiAppSessionSnapshot['issue'];
} = {}): NimiAppSessionSnapshot {
  return {
    identity: { status: 'signed-out' },
    runtime: options.reason
      ? { status: 'disconnected', reason: options.reason }
      : { status: 'disconnected' },
    busy: 'none',
    issue: options.issue ?? null,
    pendingRevocation: options.pendingRevocation ?? false,
    webView: null,
  };
}

describe('@nimiplatform/app-shell@0.27.0 lifecycle state machine', () => {
  it('applies unified viewKey precedence (ev.detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null) and ignores identity.viewKey', () => {
    const scope = makeScope('connection-1');
    const webSnapshot = makeSignedInSnapshot({
      identityViewKey: 'identity-999',
      runtime: { status: 'connected', scope },
      webView: { viewKey: 'webview-2', scope },
    });

    expect(
      resolveShellViewKey({
        detailViewKey: 'detail-3',
        snapshot: webSnapshot,
        scope,
      }),
    ).toBe('detail-3');

    expect(
      resolveShellViewKey({
        detailViewKey: undefined,
        snapshot: webSnapshot,
        scope,
      }),
    ).toBe('webview-2');

    const desktopSnapshot = makeSignedInSnapshot({
      identityViewKey: 'identity-999',
      runtime: { status: 'connected', scope },
      webView: null,
    });
    expect(
      resolveShellViewKey({
        detailViewKey: undefined,
        snapshot: desktopSnapshot,
        scope,
      }),
    ).toBe('connection-1');

    // Disconnected Desktop snapshot with webView === null must resolve to null, NEVER identity.viewKey.
    const disconnectedDesktop = makeSignedInSnapshot({
      identityViewKey: 'identity-999',
      runtime: { status: 'recovering' },
      webView: null,
    });
    expect(
      resolveShellViewKey({
        detailViewKey: null,
        snapshot: disconnectedDesktop,
        scope: null,
      }),
    ).toBeNull();
  });

  it('latches revocation across all 6 canonical REVOCATION_REASON_CODES and snapshot.pendingRevocation', () => {
    const canonicalCodes = [
      'RUNTIME_CLIENT_SOURCE_PAUSED',
      'RUNTIME_CLIENT_NOT_ADMITTED',
      'SOURCE_NOT_ALLOWED',
      'RUNTIME_CLIENT_CONTEXT_INVALID',
      'PRIMARY_RUNTIME_BINDING_CHANGED',
      'RUNTIME_CLIENT_SOURCE_CHANGED',
    ];
    expect(REVOCATION_REASON_CODES.size).toBe(6);
    for (const code of canonicalCodes) {
      expect(REVOCATION_REASON_CODES.has(code)).toBe(true);
    }

    for (const code of canonicalCodes) {
      const scope = makeScope('connection-1');
      const connected = reduceNimiShellLifecycleState(INITIAL_NIMI_SHELL_LIFECYCLE_STATE, {
        type: 'sync',
        snapshot: makeSignedInSnapshot({
          runtime: { status: 'connected', scope },
          webView: null,
        }),
        scope,
      }).state;

      const revoked = reduceNimiShellLifecycleState(connected, {
        type: 'state-change',
        snapshot: makeSignedInSnapshot({
          runtime: { status: 'disconnected' },
          webView: null,
          issue: {
            area: 'runtime',
            message: 'Access paused',
            reasonCode: code,
          },
        }),
      });

      expect(revoked.state.revocationLatched).toBe(true);
      expect(revoked.state.posture).toBe('revoked');
      expect(revoked.state.revocationReasonCode).toBe(code);
      expect(revoked.shouldClearPrivateAiState).toBe(true);
      expect(revoked.clearReason).toBe('revoked');
    }

    // pendingRevocation === true latches revocation even if snapshot runtime still appears connected.
    const scope = makeScope('connection-2');
    const pendingRevocationTransition = reduceNimiShellLifecycleState(INITIAL_NIMI_SHELL_LIFECYCLE_STATE, {
      type: 'state-change',
      snapshot: makeSignedInSnapshot({
        runtime: { status: 'connected', scope },
        pendingRevocation: true,
        webView: null,
      }),
    });
    expect(pendingRevocationTransition.state.revocationLatched).toBe(true);
    expect(pendingRevocationTransition.state.posture).toBe('revoked');
    expect(pendingRevocationTransition.state.hasActiveScope).toBe(false);
    expect(pendingRevocationTransition.shouldClearPrivateAiState).toBe(true);
  });

  it('preserves active revocationLatched on non-explicit identity signed-out (same-tick unexpected sign-out) and clears ONLY on explicit runtime.reason === signed-out', () => {
    const scope = makeScope('connection-1');
    const connected = reduceNimiShellLifecycleState(INITIAL_NIMI_SHELL_LIFECYCLE_STATE, {
      type: 'state-change',
      snapshot: makeSignedInSnapshot({
        runtime: { status: 'connected', scope },
        webView: null,
      }),
    }).state;

    // 1. Revocation fires (e.g., unexpected sign-out detected by app-shell).
    const onRevoked = reduceNimiShellLifecycleState(connected, {
      type: 'revoked',
      reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED',
      snapshot: makeSignedOutSnapshot(),
    });
    expect(onRevoked.state.revocationLatched).toBe(true);
    expect(onRevoked.state.posture).toBe('revoked');

    // 2. Same-tick scope-change with reason: 'revoked'.
    const onScopeChange = reduceNimiShellLifecycleState(onRevoked.state, {
      type: 'scope-change',
      detail: { scope: null, viewKey: null, retained: false, reason: 'revoked' },
      snapshot: makeSignedOutSnapshot(),
    });
    expect(onScopeChange.state.revocationLatched).toBe(true);
    expect(onScopeChange.state.posture).toBe('revoked');

    // 3. Same-tick state-change with identity: 'signed-out' and runtime.reason === undefined (non-explicit!).
    const onUnexpectedSignOutState = reduceNimiShellLifecycleState(onScopeChange.state, {
      type: 'state-change',
      snapshot: makeSignedOutSnapshot({ pendingRevocation: false, issue: null }),
    });
    expect(onUnexpectedSignOutState.state.revocationLatched).toBe(true);
    expect(onUnexpectedSignOutState.state.posture).toBe('revoked');

    // 4. Explicit runtime.reason === 'signed-out' WITH pendingRevocation === true MUST stay revoked!
    const onPendingExplicitSignOut = reduceNimiShellLifecycleState(onUnexpectedSignOutState.state, {
      type: 'state-change',
      snapshot: makeSignedOutSnapshot({ reason: 'signed-out', pendingRevocation: true }),
    });
    expect(onPendingExplicitSignOut.state.revocationLatched).toBe(true);
    expect(onPendingExplicitSignOut.state.posture).toBe('revoked');

    // 5. Explicit runtime.reason === 'signed-out' WITH revocation issue.reasonCode MUST stay revoked!
    const onIssueExplicitSignOut = reduceNimiShellLifecycleState(onPendingExplicitSignOut.state, {
      type: 'state-change',
      snapshot: makeSignedOutSnapshot({
        reason: 'signed-out',
        pendingRevocation: false,
        issue: {
          area: 'runtime',
          message: 'Revoked',
          reasonCode: 'SOURCE_NOT_ALLOWED',
        },
      }),
    });
    expect(onIssueExplicitSignOut.state.revocationLatched).toBe(true);
    expect(onIssueExplicitSignOut.state.posture).toBe('revoked');

    // 6. ONLY explicit runtime.reason === 'signed-out' with pendingRevocation === false and no revocation issue clears the latch.
    const onCleanExplicitSignOut = reduceNimiShellLifecycleState(onIssueExplicitSignOut.state, {
      type: 'state-change',
      snapshot: makeSignedOutSnapshot({
        reason: 'signed-out',
        pendingRevocation: false,
        issue: null,
      }),
    });
    expect(onCleanExplicitSignOut.state.revocationLatched).toBe(false);
    expect(onCleanExplicitSignOut.state.posture).toBe('signed-out');
  });

  it('keeps Desktop webView === null consistent across nimi:scope-change and same-tick nimi:state-change without wiping local drafts', () => {
    const scope1 = makeScope('connection-1');
    const connectedSnapshot = makeSignedInSnapshot({
      identityViewKey: 'identity-1',
      runtime: { status: 'connected', scope: scope1 },
      webView: null,
    });

    const connected = reduceNimiShellLifecycleState(INITIAL_NIMI_SHELL_LIFECYCLE_STATE, {
      type: 'sync',
      snapshot: connectedSnapshot,
      scope: scope1,
    }).state;
    expect(connected.posture).toBe('connected');
    expect(connected.viewKey).toBe('connection-1');

    // Desktop transient disconnect: webView === null so app-shell dispatches
    // scope-change(retained: false, reason: 'session-changed') + same-tick state-change(recovering).
    const recoveringSnapshot = makeSignedInSnapshot({
      identityViewKey: 'identity-1',
      runtime: { status: 'recovering' },
      webView: null,
      pendingRevocation: false,
      issue: null,
    });

    const afterScopeChange = reduceNimiShellLifecycleState(connected, {
      type: 'scope-change',
      detail: {
        scope: null,
        viewKey: null,
        retained: false,
        reason: 'session-changed',
      },
      snapshot: recoveringSnapshot,
    });

    const afterStateChange = reduceNimiShellLifecycleState(afterScopeChange.state, {
      type: 'state-change',
      snapshot: recoveringSnapshot,
    });

    // Both events agree: viewKey === null, not revoked, private drafts preserved.
    expect(afterScopeChange.state.viewKey).toBeNull();
    expect(afterStateChange.state.viewKey).toBeNull();
    expect(afterScopeChange.state.posture).toBe('reconnecting');
    expect(afterStateChange.state.posture).toBe('reconnecting');
    expect(afterScopeChange.state.revocationLatched).toBe(false);
    expect(afterStateChange.state.revocationLatched).toBe(false);
    expect(afterScopeChange.shouldCancelActiveAi).toBe(true);
    expect(afterScopeChange.shouldClearPrivateAiState).toBe(false);
    expect(afterStateChange.shouldClearPrivateAiState).toBe(false);
  });

  it('subscribes passively to <nimi-shell>, never opens Nimi Center on mount, and dispatches exact cancel vs clear callbacks', () => {
    const target = new EventTarget();
    const scope1 = makeScope('connection-1');
    const openCenter = vi.fn();
    const requireRuntime = vi.fn();

    let currentSnapshot: NimiAppSessionSnapshot = makeSignedInSnapshot({
      runtime: { status: 'connected', scope: scope1 },
      webView: null,
    });
    let currentScope: NimiAppScope | null = scope1;

    const fakeShell = Object.assign(target, {
      get snapshot() {
        return currentSnapshot;
      },
      get scope() {
        return currentScope;
      },
      openCenter,
      requireRuntime,
    }) as unknown as NimiShellElement;

    const onCancelActiveAi = vi.fn();
    const onClearPrivateAiState = vi.fn();
    const observedStates: Array<{ posture: string; revocationLatched: boolean }> = [];

    const unsubscribe = subscribeToNimiShellLifecycle(
      {
        onCancelActiveAi,
        onClearPrivateAiState,
        onStateChange: (state) => {
          observedStates.push({
            posture: state.posture,
            revocationLatched: state.revocationLatched,
          });
        },
      },
      { shell: fakeShell },
    );

    // Passive mount: never opens Nimi Center or probes Runtime.
    expect(openCenter).not.toHaveBeenCalled();
    expect(requireRuntime).not.toHaveBeenCalled();
    expect(observedStates.at(-1)).toEqual({ posture: 'connected', revocationLatched: false });

    // Transient Desktop disconnect: cancels active AI stream, preserves drafts (no clear).
    currentScope = null;
    currentSnapshot = makeSignedInSnapshot({
      runtime: { status: 'recovering' },
      webView: null,
    });
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'session-changed' },
      }),
    );
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: currentSnapshot },
      }),
    );
    expect(onCancelActiveAi).toHaveBeenCalledTimes(1);
    expect(onClearPrivateAiState).not.toHaveBeenCalled();

    // Unexpected sign-out revocation sequence: clears AI transient state and stays latched.
    currentSnapshot = makeSignedOutSnapshot();
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:revoked', {
        detail: { reasonCode: 'RUNTIME_CLIENT_NOT_ADMITTED' },
      }),
    );
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: currentSnapshot },
      }),
    );
    expect(onClearPrivateAiState).toHaveBeenCalledWith({ reason: 'revoked' });
    expect(observedStates.at(-1)).toEqual({ posture: 'revoked', revocationLatched: true });

    // Explicit sign-out clears revocation latch cleanly.
    currentSnapshot = makeSignedOutSnapshot({ reason: 'signed-out' });
    fakeShell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: currentSnapshot },
      }),
    );
    expect(observedStates.at(-1)).toEqual({ posture: 'signed-out', revocationLatched: false });

    unsubscribe();
  });
});
