import {
  getNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from '@nimiplatform/app-shell';

/**
 * All 6 canonical revocation / pause reason codes defined by
 * `@nimiplatform/app-shell@0.27.0`.
 */
export const REVOCATION_REASON_CODES = new Set<string>([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

export type NimiLifecyclePosture =
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'signed-out'
  | 'revoked';

export interface NimiShellLifecycleState {
  readonly posture: NimiLifecyclePosture;
  readonly viewKey: string | null;
  readonly hasActiveScope: boolean;
  readonly revocationLatched: boolean;
  readonly revocationReasonCode: string | null;
}

export interface NimiShellLifecycleTransition {
  readonly state: NimiShellLifecycleState;
  readonly shouldCancelActiveAi: boolean;
  readonly shouldClearPrivateAiState: boolean;
  readonly clearReason: 'revoked' | 'signed-out' | null;
}

export type NimiShellLifecycleEvent =
  | {
      readonly type: 'sync';
      readonly snapshot?: NimiAppSessionSnapshot | null;
      readonly scope?: NimiAppScope | null;
    }
  | {
      readonly type: 'revoked';
      readonly reasonCode?: string;
      readonly snapshot?: NimiAppSessionSnapshot | null;
    }
  | {
      readonly type: 'scope-change';
      readonly detail: {
        readonly scope: NimiAppScope | null;
        readonly viewKey?: string | null;
        readonly retained: boolean;
        readonly reason: NimiScopeChangeReason;
      };
      readonly snapshot?: NimiAppSessionSnapshot | null;
    }
  | {
      readonly type: 'state-change';
      readonly snapshot: NimiAppSessionSnapshot;
      readonly scope?: NimiAppScope | null;
    };

export const INITIAL_NIMI_SHELL_LIFECYCLE_STATE: NimiShellLifecycleState = Object.freeze({
  posture: 'disconnected',
  viewKey: null,
  hasActiveScope: false,
  revocationLatched: false,
  revocationReasonCode: null,
});

export function isRevocationReasonCode(reasonCode: string | null | undefined): boolean {
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode);
}

export function isSnapshotRevoked(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) {
    return false;
  }
  return Boolean(snapshot.pendingRevocation) || isRevocationReasonCode(snapshot.issue?.reasonCode);
}

/**
 * Only explicit user/session sign-out (`runtime.reason === 'signed-out'`)
 * without `pendingRevocation` or a canonical revocation `issue.reasonCode`
 * may release an active `revocationLatched` state into `signed-out`.
 */
export function isExplicitSignOutSnapshot(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot) {
    return false;
  }
  return (
    snapshot.runtime.status === 'disconnected'
    && snapshot.runtime.reason === 'signed-out'
    && !snapshot.pendingRevocation
    && !isRevocationReasonCode(snapshot.issue?.reasonCode)
  );
}

export function isCleanConnectedSnapshot(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot) {
    return false;
  }
  return (
    snapshot.identity.status === 'signed-in'
    && snapshot.runtime.status === 'connected'
    && !snapshot.pendingRevocation
    && !isRevocationReasonCode(snapshot.issue?.reasonCode)
  );
}

/**
 * Unified `viewKey` resolution across `@nimiplatform/app-shell@0.27.0` events:
 * `ev.detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null`.
 * Never compares `scope.viewKey` (`connection-*`) against `webView.viewKey`
 * or `identity.viewKey`.
 */
export function resolveShellViewKey(input: {
  readonly detailViewKey?: string | null;
  readonly snapshot?: NimiAppSessionSnapshot | null;
  readonly scope?: NimiAppScope | null;
}): string | null {
  return input.detailViewKey ?? input.snapshot?.webView?.viewKey ?? input.scope?.viewKey ?? null;
}

function resolveEffectiveScope(
  eventScope: NimiAppScope | null | undefined,
  snapshot: NimiAppSessionSnapshot | null | undefined,
): NimiAppScope | null {
  if (eventScope !== undefined) {
    return eventScope;
  }
  if (!snapshot) {
    return null;
  }
  if (snapshot.runtime.status === 'connected') {
    return snapshot.runtime.scope;
  }
  return snapshot.webView?.scope ?? null;
}

export function reduceNimiShellLifecycleState(
  prev: NimiShellLifecycleState,
  event: NimiShellLifecycleEvent,
): NimiShellLifecycleTransition {
  const snapshot = event.snapshot ?? null;
  const detailViewKey = event.type === 'scope-change' ? event.detail.viewKey : undefined;
  const rawScope = event.type === 'scope-change'
    ? event.detail.scope
    : event.type === 'revoked'
      ? null
      : resolveEffectiveScope(event.scope, snapshot);

  const scope = isSnapshotRevoked(snapshot) || event.type === 'revoked'
    ? null
    : rawScope;

  const viewKey = resolveShellViewKey({
    detailViewKey,
    snapshot,
    scope,
  });

  const reasonCodeFromEvent = event.type === 'revoked'
    ? event.reasonCode
    : snapshot?.issue?.reasonCode;

  const isRevokedNow =
    event.type === 'revoked'
    || (event.type === 'scope-change' && event.detail.reason === 'revoked')
    || isSnapshotRevoked(snapshot);

  const explicitSignOut = isExplicitSignOutSnapshot(snapshot);
  const cleanConnected = isCleanConnectedSnapshot(snapshot)
    || (event.type === 'scope-change'
      && event.detail.reason === 'connected'
      && scope !== null
      && !isSnapshotRevoked(snapshot));

  let revocationLatched = prev.revocationLatched;
  let revocationReasonCode = prev.revocationReasonCode;

  if (isRevokedNow) {
    revocationLatched = true;
    revocationReasonCode = reasonCodeFromEvent ?? prev.revocationReasonCode ?? null;
  } else if (explicitSignOut) {
    revocationLatched = false;
    revocationReasonCode = null;
  } else if (cleanConnected) {
    revocationLatched = false;
    revocationReasonCode = null;
  }
  // IMPORTANT: On non-explicit `identity.status === 'signed-out'`
  // (`runtime.reason !== 'signed-out'`, such as same-tick unexpected sign-out),
  // preserve any active `revocationLatched` state rather than downgrading it.

  let posture: NimiLifecyclePosture;
  if (revocationLatched) {
    posture = 'revoked';
  } else if (
    explicitSignOut
    || snapshot?.identity.status === 'signed-out'
    || (event.type === 'scope-change' && event.detail.reason === 'signed-out')
  ) {
    posture = 'signed-out';
  } else if (scope !== null) {
    posture = 'connected';
  } else if (snapshot?.runtime.status === 'recovering' || snapshot?.runtime.status === 'connecting') {
    posture = 'reconnecting';
  } else {
    posture = 'disconnected';
  }

  const hasActiveScope = !revocationLatched && posture === 'connected' && scope !== null;
  const nextState: NimiShellLifecycleState = Object.freeze({
    posture,
    viewKey,
    hasActiveScope,
    revocationLatched,
    revocationReasonCode,
  });

  const scopeDropped = prev.hasActiveScope && !hasActiveScope;
  const connectedViewChanged =
    prev.hasActiveScope
    && hasActiveScope
    && prev.viewKey !== null
    && viewKey !== null
    && prev.viewKey !== viewKey;

  const shouldCancelActiveAi =
    scopeDropped
    || connectedViewChanged
    || (isRevokedNow && !prev.revocationLatched)
    || (posture === 'signed-out' && prev.posture !== 'signed-out');

  const enteringRevoked = posture === 'revoked' && prev.posture !== 'revoked';
  const enteringSignedOut = posture === 'signed-out' && prev.posture !== 'signed-out';
  const shouldClearPrivateAiState = enteringRevoked || enteringSignedOut;
  const clearReason = enteringRevoked
    ? 'revoked'
    : enteringSignedOut
      ? 'signed-out'
      : null;

  return {
    state: nextState,
    shouldCancelActiveAi,
    shouldClearPrivateAiState,
    clearReason,
  };
}

export interface SubscribeNimiShellLifecycleCallbacks {
  readonly onCancelActiveAi?: () => void;
  readonly onClearPrivateAiState?: (info: { readonly reason: 'revoked' | 'signed-out' }) => void;
  readonly onStateChange?: (state: NimiShellLifecycleState) => void;
}

export interface SubscribeNimiShellLifecycleOptions {
  readonly shell?: NimiShellElement | null;
}

/**
 * Passively subscribes to `<nimi-shell>` lifecycle events without ever opening
 * Nimi Center or probing Runtime on mount. Preserves local user drafts across
 * transient disconnects (including Desktop `webView === null`) and clears
 * Nimi-derived AI output/draft state only on revocation or sign-out.
 */
export function subscribeToNimiShellLifecycle(
  callbacks: SubscribeNimiShellLifecycleCallbacks,
  options: SubscribeNimiShellLifecycleOptions = {},
): () => void {
  const shell = options.shell !== undefined
    ? options.shell
    : (typeof document !== 'undefined' ? getNimiShell() : null);

  if (!shell) {
    return () => undefined;
  }

  let current = reduceNimiShellLifecycleState(INITIAL_NIMI_SHELL_LIFECYCLE_STATE, {
    type: 'sync',
    snapshot: shell.snapshot ?? null,
    scope: shell.scope ?? null,
  }).state;
  callbacks.onStateChange?.(current);

  const applyEvent = (event: NimiShellLifecycleEvent): void => {
    const transition = reduceNimiShellLifecycleState(current, event);
    current = transition.state;
    callbacks.onStateChange?.(current);
    if (transition.shouldCancelActiveAi) {
      callbacks.onCancelActiveAi?.();
    }
    if (transition.shouldClearPrivateAiState && transition.clearReason) {
      callbacks.onClearPrivateAiState?.({ reason: transition.clearReason });
    }
  };

  const handleRevoked = (ev: CustomEvent<{ readonly reasonCode?: string }>): void => {
    applyEvent({
      type: 'revoked',
      reasonCode: ev.detail?.reasonCode,
      snapshot: shell.snapshot ?? null,
    });
  };

  const handleScopeChange = (
    ev: CustomEvent<{
      readonly scope: NimiAppScope | null;
      readonly viewKey: string | null;
      readonly retained: boolean;
      readonly reason: NimiScopeChangeReason;
    }>,
  ): void => {
    if (!ev.detail) {
      return;
    }
    applyEvent({
      type: 'scope-change',
      detail: ev.detail,
      snapshot: shell.snapshot ?? null,
    });
  };

  const handleStateChange = (
    ev: CustomEvent<{ readonly snapshot: NimiAppSessionSnapshot }>,
  ): void => {
    if (!ev.detail?.snapshot) {
      return;
    }
    applyEvent({
      type: 'state-change',
      snapshot: ev.detail.snapshot,
    });
  };

  shell.addEventListener('nimi:revoked', handleRevoked as EventListener);
  shell.addEventListener('nimi:scope-change', handleScopeChange as EventListener);
  shell.addEventListener('nimi:state-change', handleStateChange as EventListener);

  return () => {
    shell.removeEventListener('nimi:revoked', handleRevoked as EventListener);
    shell.removeEventListener('nimi:scope-change', handleScopeChange as EventListener);
    shell.removeEventListener('nimi:state-change', handleStateChange as EventListener);
  };
}
