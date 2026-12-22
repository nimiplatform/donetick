export interface LocalSessionResult {
  readonly ready: boolean;
  readonly provisioned: boolean;
  readonly token?: string;
}

interface LocalSessionTokenPayload {
  readonly access_token?: string;
  readonly token?: string;
  readonly access_token_expiry?: string;
  readonly expire?: string;
  readonly refresh_token_expiry?: string;
}

export interface LocalSessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface EnsureLocalSessionOptions {
  readonly force?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly storage?: LocalSessionStorage;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly timezone?: string;
}

function resolveBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function readUsableLocalToken(storage: LocalSessionStorage): string | null {
  const token = storage.getItem('token');
  if (!token) {
    return null;
  }
  const expiry = storage.getItem('token_expiry');
  if (!expiry) {
    return token;
  }
  const parsed = Date.parse(expiry);
  if (Number.isNaN(parsed)) {
    return null;
  }
  // Treat tokens expiring within 60 seconds as stale.
  return Date.now() + 60_000 < parsed ? token : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let inFlightSession: Promise<LocalSessionResult> | null = null;

/**
 * Ensures the embedded local household Donetick backend has an active JWT session
 * on cold launch without showing a login wall. Idempotently provisions the local
 * household, starter labels, and starter recurring chores on first run.
 */
export async function ensureLocalHouseholdSession(
  options: EnsureLocalSessionOptions = {},
): Promise<LocalSessionResult> {
  const storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!storage) {
    return { ready: false, provisioned: false };
  }

  const token = options.force ? null : readUsableLocalToken(storage);
  if (token) {
    return {
      ready: true,
      provisioned: false,
      token,
    };
  }

  if (inFlightSession && !options.fetchImpl) {
    return inFlightSession;
  }

  const run = async (): Promise<LocalSessionResult> => {
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      return { ready: false, provisioned: false };
    }

    const maxAttempts = options.maxAttempts ?? 15;
    const retryDelayMs = options.retryDelayMs ?? 300;
    const timezone = options.timezone ?? resolveBrowserTimezone();

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await fetchImpl('/api/v1/nimi/local-session', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ timezone }),
        });

        if (response.ok) {
          const payload = (await response.json()) as LocalSessionTokenPayload;
          const accessToken = payload.access_token || payload.token;
          if (!accessToken) {
            return { ready: false, provisioned: false };
          }

          storage.setItem('token', accessToken);
          const accessExpiry = payload.access_token_expiry || payload.expire;
          if (accessExpiry) {
            storage.setItem('token_expiry', accessExpiry);
          }
          if (payload.refresh_token_expiry) {
            storage.setItem('refresh_token_expiry', payload.refresh_token_expiry);
          }

          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('authTokensSaved'));
          }

          return {
            ready: true,
            provisioned: true,
            token: accessToken,
          };
        }

        // Retry while the embedded Go companion is still running initial SQLite migrations.
        if ((response.status === 503 || response.status === 502) && attempt < maxAttempts) {
          await delay(retryDelayMs);
          continue;
        }
        return { ready: false, provisioned: false };
      } catch {
        if (attempt < maxAttempts) {
          await delay(retryDelayMs);
          continue;
        }
        return { ready: false, provisioned: false };
      }
    }

    return { ready: false, provisioned: false };
  };

  if (options.fetchImpl) {
    return run();
  }

  inFlightSession = run().finally(() => {
    inFlightSession = null;
  });
  return inFlightSession;
}
