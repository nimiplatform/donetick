import {
  getNimiShell,
  type NimiAppSessionSnapshot,
  type NimiShellElement,
} from '@nimiplatform/app-shell';

export type NimiLifecyclePosture =
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'signed-out'
  | 'revoked';

export interface NimiShellLifecycleState {
  readonly posture: NimiLifecyclePosture;
  readonly identityKey: string | null;
  readonly viewKey: string | null;
  readonly hasActiveScope: boolean;
  readonly revocationLatched: boolean;
  readonly revocationReasonCode: string | null;
}

export interface NimiShellLifecycleTransition {
  readonly state: NimiShellLifecycleState;
  readonly shouldCancelActiveAi: boolean;
  readonly shouldClearPrivateAiState: boolean;
  readonly clearReason: 'revoked' | 'signed-out' | 'session-changed' | null;
}

export const INITIAL_NIMI_SHELL_LIFECYCLE_STATE: NimiShellLifecycleState = Object.freeze({
  posture: 'disconnected',
  identityKey: null,
  viewKey: null,
  hasActiveScope: false,
  revocationLatched: false,
  revocationReasonCode: null,
});

export function reduceNimiShellLifecycleState(
  prev: NimiShellLifecycleState,
  snapshot: NimiAppSessionSnapshot,
): NimiShellLifecycleTransition {
  const { identity, runtime, revoked, view } = snapshot;
  const identityKey = !revoked && identity.status === 'signed-in' ? identity.viewKey : null;
  const identityChanged = prev.identityKey !== null && identityKey !== prev.identityKey;
  const viewKey = revoked ? null : view?.viewKey ?? null;
  const hasActiveScope = !revoked && Boolean(view?.scope);
  const posture = revoked ? 'revoked'
    : identity.status === 'signed-out' ? 'signed-out'
    : hasActiveScope ? 'connected'
    : view || runtime.status === 'recovering' || runtime.status === 'connecting' ? 'reconnecting'
    : 'disconnected';
  const nextState: NimiShellLifecycleState = Object.freeze({
    posture,
    identityKey,
    viewKey,
    hasActiveScope,
    revocationLatched: revoked,
    revocationReasonCode: revoked ? snapshot.issue?.reasonCode ?? null : null,
  });

  const scopeDropped = prev.hasActiveScope && !hasActiveScope;
  const connectedViewChanged =
    prev.hasActiveScope
    && hasActiveScope
    && prev.viewKey !== null
    && viewKey !== null
    && prev.viewKey !== viewKey;

  const shouldCancelActiveAi =
    identityChanged
    || scopeDropped
    || connectedViewChanged
    || (revoked && !prev.revocationLatched)
    || (posture === 'signed-out' && prev.posture !== 'signed-out');

  const enteringRevoked = posture === 'revoked' && prev.posture !== 'revoked';
  const enteringSignedOut = posture === 'signed-out' && prev.posture !== 'signed-out';
  const shouldClearPrivateAiState = enteringRevoked || enteringSignedOut || identityChanged;
  const clearReason = enteringRevoked
    ? 'revoked'
    : enteringSignedOut
      ? 'signed-out'
      : identityChanged ? 'session-changed' : null;

  return {
    state: nextState,
    shouldCancelActiveAi,
    shouldClearPrivateAiState,
    clearReason,
  };
}

export interface SubscribeNimiShellLifecycleCallbacks {
  readonly onCancelActiveAi?: () => void;
  readonly onClearPrivateAiState?: (info: { readonly reason: 'revoked' | 'signed-out' | 'session-changed' }) => void;
  readonly onStateChange?: (state: NimiShellLifecycleState) => void;
}

export interface SubscribeNimiShellLifecycleOptions {
  readonly shell?: NimiShellElement | null;
}

/** Cancel interrupted AI work while keeping local household drafts. */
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

  let current = INITIAL_NIMI_SHELL_LIFECYCLE_STATE;
  const sync = () => {
    const transition = reduceNimiShellLifecycleState(current, shell.snapshot);
    current = transition.state;
    callbacks.onStateChange?.(current);
    if (transition.shouldCancelActiveAi) callbacks.onCancelActiveAi?.();
    if (transition.shouldClearPrivateAiState && transition.clearReason) {
      callbacks.onClearPrivateAiState?.({ reason: transition.clearReason });
    }
  };
  shell.addEventListener('nimi:state-change', sync);
  shell.addEventListener('nimi:ready', sync);
  if (shell.ready) sync();
  return () => {
    shell.removeEventListener('nimi:state-change', sync);
    shell.removeEventListener('nimi:ready', sync);
  };
}
