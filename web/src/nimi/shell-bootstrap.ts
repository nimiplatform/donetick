import { registerNimiShellElements } from '@nimiplatform/app-shell/runtime';

declare const __NIMI_APP_SHELL_BOOTSTRAP__: unknown;

let initialized = false;

/**
 * Registers the native `<nimi-shell>` and `<nimi-model-pill>` custom elements once
 * and injects `#nimi-shell-bootstrap` in production Electron bundles when Vite did not
 * pre-inject it during dev serve. Never opens Nimi Center or clears local chores/drafts.
 */
export function initNimiShellForNativeRenderer(): void {
  if (initialized || typeof document === 'undefined') {
    return;
  }
  initialized = true;

  if (
    !document.getElementById('nimi-shell-bootstrap')
    && typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== 'undefined'
  ) {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
    document.head.appendChild(script);
  }

  registerNimiShellElements();
}
