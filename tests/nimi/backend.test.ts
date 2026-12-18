import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DonetickBackend,
  NIMI_READY_PREFIX,
  buildDonetickBackendEnv,
  buildDonetickSelfhostedYaml,
  isSandboxProtectedBackendPath,
  parseReadyPortLine,
  shouldProxyToBackend,
} from '../../src-electron/backend.ts';
import {
  buildCreateChorePayload,
  parseChoreDraftFromOutput,
  type HouseholdContextSnapshot,
} from '../../web/src/nimi/planner.ts';

describe('Donetick Electron companion backend helpers', () => {
  it('builds isolated local-only SQLite env and selfhosted yaml with external relays disabled', () => {
    const yaml = buildDonetickSelfhostedYaml({
      jwtSecret: 'a'.repeat(64),
      storageDir: 'C:\\Users\\demo\\donetick-data\\storage',
    });

    expect(yaml).toContain('is_done_tick_dot_com: false');
    expect(yaml).toContain('is_user_creation_disabled: true');
    expect(yaml).toContain('single_circle_instance: true');
    expect(yaml).toContain('serve_frontend: false');
    expect(yaml).toContain('serve_swagger: false');
    expect(yaml).toContain('storage_type: "local"');
    expect(yaml).toContain('base_path: "C:/Users/demo/donetick-data/storage"');
    expect(yaml).toContain('bridge:\n  enabled: false');
    expect(yaml).toContain('mcp:\n  enabled: false');

    const env = buildDonetickBackendEnv({
      dataDir: 'C:\\Users\\demo\\donetick-data',
      hostKey: 'b'.repeat(64),
      baseEnv: {},
    });

    expect(env.DT_ENV).toBe('selfhosted');
    expect(env.DT_SQLITE_PATH).toContain('C:/Users/demo/donetick-data/donetick.db?');
    expect(env.DT_SQLITE_PATH).toContain('journal_mode(WAL)');
    expect(env.DONETICK_NIMI_HOST_KEY).toBe('b'.repeat(64));
    expect(env.DONETICK_NIMI_READY_STDOUT).toBe('1');
    expect(env.DONETICK_NIMI_LISTEN_ADDR).toBe('127.0.0.1:0');
  });

  it('parses valid ready port lines and ignores non-ready log lines', () => {
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{"ready":49210}`)).toBe(49210);
    expect(parseReadyPortLine('--ConfigLoad name : selfhosted')).toBeNull();
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{"ready":0}`)).toBeNull();
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{"ready":70000}`)).toBeNull();
    expect(parseReadyPortLine(`${NIMI_READY_PREFIX}{bad-json}`)).toBeNull();
  });

  it('routes only explicit backend API paths and sandboxes API responses', () => {
    expect(shouldProxyToBackend('/api/v1/chores/')).toBe(true);
    expect(shouldProxyToBackend('/api/v1/nimi/local-session')).toBe(true);
    expect(shouldProxyToBackend('/health')).toBe(true);
    expect(shouldProxyToBackend('/eapi/v1/chore')).toBe(true);
    expect(shouldProxyToBackend('/home')).toBe(false);
    expect(shouldProxyToBackend('/chores')).toBe(false);
    expect(shouldProxyToBackend('/assets/index.js')).toBe(false);

    expect(isSandboxProtectedBackendPath('/api/v1/chores/')).toBe(true);
    expect(isSandboxProtectedBackendPath('/index.html')).toBe(false);
  });

  it('spawns compiled Go companion, enforces host key, idempotently seeds household, and persists AI-drafted chores in SQLite', async () => {
    const repoRoot = process.cwd();
    const exeName = process.platform === 'win32' ? 'donetick.exe' : 'donetick';
    const binaryPath = path.join(repoRoot, '.nimi', 'local', 'backend', exeName);
    if (!existsSync(binaryPath)) {
      throw new Error(`Expected compiled Go companion binary at ${binaryPath}`);
    }

    const tempProfile = mkdtempSync(path.join(os.tmpdir(), 'donetick-vitest-'));
    const backend = new DonetickBackend(repoRoot, tempProfile, false);
    try {
      const port = await backend.waitForPort();
      expect(port).toBeGreaterThan(0);

      // Direct unauthenticated localhost access without X-Nimi-Host-Key must fail closed (403).
      const directRes = await fetch(`http://127.0.0.1:${port}/api/v1/nimi/local-session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ timezone: 'UTC' }),
      });
      expect(directRes.status).toBe(403);

      // First proxied local-session provisions household, members, labels, and starter chores.
      const sessionRes = await backend.proxyRequest(
        '/api/v1/nimi/local-session',
        '',
        new Request('http://127.0.0.1:4434/api/v1/nimi/local-session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ timezone: 'America/Los_Angeles' }),
        }),
      );
      expect(sessionRes.status).toBe(200);
      const sessionPayload = (await sessionRes.json()) as {
        access_token?: string;
        token?: string;
        token_type?: string;
      };
      const jwtToken = sessionPayload.access_token || sessionPayload.token || '';
      expect(jwtToken.length).toBeGreaterThan(20);

      // Second local-session call must be idempotent (no duplicate chores or members).
      const secondSessionRes = await backend.proxyRequest(
        '/api/v1/nimi/local-session',
        '',
        new Request('http://127.0.0.1:4434/api/v1/nimi/local-session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ timezone: 'America/Los_Angeles' }),
        }),
      );
      expect(secondSessionRes.status).toBe(200);

      const authHeaders = {
        authorization: `Bearer ${jwtToken}`,
        'content-type': 'application/json',
      };

      // Verify user profile timezone was applied cleanly (prevents TimezonePrompt popup).
      const profileRes = await backend.proxyRequest(
        '/api/v1/users/profile',
        '',
        new Request('http://127.0.0.1:4434/api/v1/users/profile', { headers: authHeaders }),
      );
      expect(profileRes.status).toBe(200);
      const profileBody = (await profileRes.json()) as {
        res: { id: number; username: string; displayName: string; timezone: string };
      };
      expect(profileBody.res.username).toBe('household');
      expect(profileBody.res.timezone).toBe('America/Los_Angeles');

      // Verify household members (Alex + Jordan for fair rotation).
      const membersRes = await backend.proxyRequest(
        '/api/v1/circles/members',
        '',
        new Request('http://127.0.0.1:4434/api/v1/circles/members', { headers: authHeaders }),
      );
      expect(membersRes.status).toBe(200);
      const membersBody = (await membersRes.json()) as {
        res: Array<{ userId: number; displayName: string; username: string }>;
      };
      expect(membersBody.res.length).toBe(2);

      // Verify starter labels exist.
      const labelsRes = await backend.proxyRequest(
        '/api/v1/labels',
        '',
        new Request('http://127.0.0.1:4434/api/v1/labels', { headers: authHeaders }),
      );
      expect(labelsRes.status).toBe(200);
      const labelsRaw = (await labelsRes.json()) as
        | Array<{ id: number; name: string }>
        | { res: Array<{ id: number; name: string }> };
      const labelsList = Array.isArray(labelsRaw) ? labelsRaw : labelsRaw.res;
      expect(labelsList.map((l) => l.name)).toContain('Home Maintenance');

      // Verify starter recurring chores exist and were not duplicated.
      const starterChoresRes = await backend.proxyRequest(
        '/api/v1/chores/',
        '',
        new Request('http://127.0.0.1:4434/api/v1/chores/', { headers: authHeaders }),
      );
      expect(starterChoresRes.status).toBe(200);
      const starterChoresBody = (await starterChoresRes.json()) as {
        res: Array<{ id: number; name: string }>;
      };
      expect(starterChoresBody.res.length).toBe(4);

      // Build an AI chore draft payload and write it into the real Donetick Go SQLite API.
      const householdContext: HouseholdContextSnapshot = {
        todayIso: '2026-12-18',
        timezone: 'America/Los_Angeles',
        currentUserId: profileBody.res.id,
        members: membersBody.res.map((m) => ({
          userId: m.userId,
          displayName: m.displayName,
          username: m.username,
        })),
        labels: labelsList,
        chores: [],
      };
      const aiOutput = [
        'Scheduled a recurring 90-day water filter replacement with fair household rotation.',
        '```json',
        JSON.stringify({
          name: 'Replace water filter',
          description: 'Flush new cartridge for 2 minutes after replacing.',
          frequencyType: 'interval',
          frequency: 90,
          frequencyUnit: 'days',
          assignStrategy: 'least_completed',
          priority: 2,
          nextDueDate: '2026-12-20',
          isRolling: true,
          points: 25,
          assigneeIds: membersBody.res.map((m) => m.userId),
          labelNames: ['Home Maintenance'],
          subTasks: ['Shut off supply valve', 'Install new cartridge', 'Flush line'],
        }),
        '```',
      ].join('\n');

      const draft = parseChoreDraftFromOutput(aiOutput, householdContext);
      expect(draft).not.toBeNull();
      const createPayload = buildCreateChorePayload(draft!, householdContext);

      const createRes = await backend.proxyRequest(
        '/api/v1/chores/',
        '',
        new Request('http://127.0.0.1:4434/api/v1/chores/', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(createPayload),
        }),
      );
      expect(createRes.status).toBe(200);
      const createdBody = (await createRes.json()) as { res: number };
      expect(createdBody.res).toBeGreaterThan(0);

      // Verify the newly created chore persists and is readable via GET /api/v1/chores/:id.
      const getChoreRes = await backend.proxyRequest(
        `/api/v1/chores/${createdBody.res}`,
        '',
        new Request(`http://127.0.0.1:4434/api/v1/chores/${createdBody.res}`, { headers: authHeaders }),
      );
      expect(getChoreRes.status).toBe(200);
      const persistedChore = (await getChoreRes.json()) as {
        res: {
          id: number;
          name: string;
          frequencyType: string;
          frequency: number;
          assignStrategy: string;
          priority: number;
          subTasks: Array<{ name: string }>;
        };
      };
      expect(persistedChore.res.name).toBe('Replace water filter');
      expect(persistedChore.res.frequencyType).toBe('interval');
      expect(persistedChore.res.frequency).toBe(90);
      expect(persistedChore.res.assignStrategy).toBe('least_completed');
      expect(persistedChore.res.priority).toBe(2);
      expect(persistedChore.res.subTasks?.length).toBe(3);

      // Verify SQLite DB file exists exclusively inside the temp Nimi profile directory.
      expect(existsSync(path.join(tempProfile, 'donetick-data', 'donetick.db'))).toBe(true);
    } finally {
      backend.stop();
      await new Promise((resolve) => setTimeout(resolve, 400));
      rmSync(tempProfile, { recursive: true, force: true });
    }
  }, 30_000);
});
