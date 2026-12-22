import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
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
  commitAcceptedChoreDraft,
  runChorePlannerStream,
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
      const listChores = async (): Promise<Array<{ id: number; name: string }>> => {
        const res = await backend.proxyRequest(
          '/api/v1/chores/',
          '',
          new Request('http://127.0.0.1:4434/api/v1/chores/', { headers: authHeaders }),
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { res: Array<{ id: number; name: string }> };
        return body.res;
      };
      expect((await listChores()).length).toBe(4);

      const alex = membersBody.res.find((m) => m.username === 'household')!;
      const jordan = membersBody.res.find((m) => m.username === 'household_partner')!;
      expect(alex).toBeDefined();
      expect(jordan).toBeDefined();

      // 1. CRITICAL AI CONFIRMATION BOUNDARY:
      // Running the AI planner stream MUST NOT auto-create or mutate any chore in SQLite.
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
          assigneeIds: [alex.userId, jordan.userId],
          labelNames: ['Home Maintenance'],
          subTasks: ['Shut off supply valve', 'Install new cartridge', 'Flush line'],
        }),
        '```',
      ].join('\n');

      const scopeAbort = new AbortController();
      const plannerResult = await runChorePlannerStream({
        mode: 'draft',
        promptText: 'Replace water filter every 90 days, rotate fairly, high priority',
        householdContext,
        requireRuntime: vi.fn().mockResolvedValue({
          ok: true,
          scope: {
            signal: scopeAbort.signal,
            client: {
              ai: {
                text: {
                  streamTurn: vi.fn().mockResolvedValue({
                    cancel: vi.fn(),
                    async *[Symbol.asyncIterator]() {
                      yield { type: 'delta' as const, text: aiOutput };
                      yield { type: 'completed' as const };
                    },
                  }),
                },
              },
            },
          },
        }) as never,
      });
      expect(plannerResult.status).toBe('completed');
      if (plannerResult.status !== 'completed') return;
      expect(plannerResult.draft).not.toBeNull();

      // SQLite chore list MUST still contain ONLY the 4 starter chores before explicit acceptance!
      expect((await listChores()).length).toBe(4);

      // 2. Explicit user acceptance commits the reviewed AI draft to SQLite.
      const { response: createdAiChore } = await commitAcceptedChoreDraft(
        plannerResult.draft,
        householdContext,
        async (createPayload) => {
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
          return (await createRes.json()) as { res: number };
        },
      );
      expect(createdAiChore.res).toBeGreaterThan(0);
      expect((await listChores()).length).toBe(5);

      const readChore = async (id: number) => {
        const res = await backend.proxyRequest(
          `/api/v1/chores/${id}`,
          '',
          new Request(`http://127.0.0.1:4434/api/v1/chores/${id}`, { headers: authHeaders }),
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          res: {
            id: number;
            name: string;
            frequencyType: string;
            frequency: number;
            assignStrategy: string;
            assignedTo: number;
            nextDueDate: string;
            priority: number;
            subTasks: Array<{ name: string }>;
          };
        };
        return body.res;
      };

      const persistedAiChore = await readChore(createdAiChore.res);
      expect(persistedAiChore.name).toBe('Replace water filter');
      expect(persistedAiChore.frequencyType).toBe('interval');
      expect(persistedAiChore.frequency).toBe(90);
      expect(persistedAiChore.assignStrategy).toBe('least_completed');
      expect(persistedAiChore.assignedTo).toBe(alex.userId);
      expect(persistedAiChore.priority).toBe(2);
      expect(persistedAiChore.subTasks?.length).toBe(3);

      // Complete the AI-accepted 90-day least_completed chore and verify +90d next due date
      // and fair least_completed rotation once Alex has recorded completion history.
      const completeAiRes = await backend.proxyRequest(
        `/api/v1/chores/${createdAiChore.res}/do`,
        '',
        new Request(`http://127.0.0.1:4434/api/v1/chores/${createdAiChore.res}/do`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            completedBy: alex.userId,
            completedTime: '2026-12-20T12:00:00Z',
          }),
        }),
      );
      expect(completeAiRes.status).toBe(200);
      const afterAiComplete = await readChore(createdAiChore.res);
      expect([alex.userId, jordan.userId]).toContain(afterAiComplete.assignedTo);
      expect(afterAiComplete.nextDueDate.slice(0, 10)).toBe('2027-03-20');

      // With Alex now holding 1 recorded completion vs Jordan's 0, completing as Alex again
      // must deterministically rotate least_completed to Jordan and advance another 90 days.
      const completeAiSecondRes = await backend.proxyRequest(
        `/api/v1/chores/${createdAiChore.res}/do`,
        '',
        new Request(`http://127.0.0.1:4434/api/v1/chores/${createdAiChore.res}/do`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            completedBy: alex.userId,
            completedTime: '2027-03-20T12:00:00Z',
          }),
        }),
      );
      expect(completeAiSecondRes.status).toBe(200);
      const afterAiSecondComplete = await readChore(createdAiChore.res);
      expect(afterAiSecondComplete.assignedTo).toBe(jordan.userId);
      expect(afterAiSecondComplete.nextDueDate.slice(0, 10)).toBe('2027-06-18');

      // 3. Create a recurring weekly round-robin chore, assign to Alex, complete twice,
      // and verify full assignee rotation (Alex -> Jordan -> Alex) and exact next due dates (+7d, +14d).
      const weeklyCreateRes = await backend.proxyRequest(
        '/api/v1/chores/',
        '',
        new Request('http://127.0.0.1:4434/api/v1/chores/', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            name: 'Take out compost bins',
            description: 'Roll green bin to the curb every Sunday morning.',
            frequencyType: 'weekly',
            frequency: 1,
            frequencyMetadata: { timezone: 'UTC' },
            nextDueDate: '2026-12-20T09:00:00Z',
            isRolling: false,
            assignStrategy: 'round_robin',
            assignedTo: alex.userId,
            assignees: [{ userId: alex.userId }, { userId: jordan.userId }],
            isActive: true,
            isPrivate: false,
            notification: false,
            priority: 2,
            points: 15,
            labelsV2: [],
          }),
        }),
      );
      expect(weeklyCreateRes.status).toBe(200);
      const weeklyChoreId = ((await weeklyCreateRes.json()) as { res: number }).res;
      expect(weeklyChoreId).toBeGreaterThan(0);

      const initialWeekly = await readChore(weeklyChoreId);
      expect(initialWeekly.assignedTo).toBe(alex.userId);
      expect(initialWeekly.nextDueDate.slice(0, 10)).toBe('2026-12-20');

      // First completion by Alex -> rotates to Jordan, next due date moves +7 days to 2026-12-27.
      const firstDoRes = await backend.proxyRequest(
        `/api/v1/chores/${weeklyChoreId}/do`,
        '',
        new Request(`http://127.0.0.1:4434/api/v1/chores/${weeklyChoreId}/do`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            completedBy: alex.userId,
            completedTime: '2026-12-20T10:00:00Z',
          }),
        }),
      );
      expect(firstDoRes.status).toBe(200);
      const afterFirstDo = await readChore(weeklyChoreId);
      expect(afterFirstDo.assignedTo).toBe(jordan.userId);
      expect(afterFirstDo.nextDueDate.slice(0, 10)).toBe('2026-12-27');

      // Second completion by Jordan -> rotates back to Alex, next due date moves +7 days to 2027-01-03.
      const secondDoRes = await backend.proxyRequest(
        `/api/v1/chores/${weeklyChoreId}/do`,
        '',
        new Request(`http://127.0.0.1:4434/api/v1/chores/${weeklyChoreId}/do`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            completedBy: jordan.userId,
            completedTime: '2026-12-27T10:00:00Z',
          }),
        }),
      );
      expect(secondDoRes.status).toBe(200);
      const afterSecondDo = await readChore(weeklyChoreId);
      expect(afterSecondDo.assignedTo).toBe(alex.userId);
      expect(afterSecondDo.nextDueDate.slice(0, 10)).toBe('2027-01-03');

      // Verify both completions were persisted in chore history.
      const historyRes = await backend.proxyRequest(
        `/api/v1/chores/${weeklyChoreId}/history`,
        '',
        new Request(`http://127.0.0.1:4434/api/v1/chores/${weeklyChoreId}/history`, { headers: authHeaders }),
      );
      expect(historyRes.status).toBe(200);
      const historyBody = (await historyRes.json()) as {
        res: Array<{ userId: number; completedDate: string }>;
      };
      expect(historyBody.res.length).toBe(2);

      // Verify SQLite DB file exists exclusively inside the temp Nimi profile directory.
      expect(existsSync(path.join(tempProfile, 'donetick-data', 'donetick.db'))).toBe(true);

      // Verify clean backend shutdown stops proxying immediately.
      await backend.stopAndWait();
      await expect(
        backend.proxyRequest(
          '/api/v1/chores/',
          '',
          new Request('http://127.0.0.1:4434/api/v1/chores/', { headers: authHeaders }),
        ),
      ).rejects.toThrow();
    } finally {
      await backend.stopAndWait();
      rmSync(tempProfile, { recursive: true, force: true });
    }
  }, 30_000);
});
