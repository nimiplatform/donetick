import { describe, expect, it, vi } from 'vitest';
import { ensureLocalHouseholdSession, type LocalSessionStorage } from './local-session.js';
import {
  PLANNER_SLOT_ID,
  buildChoreDraftMessages,
  buildCreateChorePayload,
  buildWeeklyPlanMessages,
  commitAcceptedChoreDraft,
  parseChoreDraftFromOutput,
  runChorePlannerStream,
  type HouseholdContextSnapshot,
} from './planner.js';

function createMemoryStorage(initial: Record<string, string> = {}): LocalSessionStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const SAMPLE_HOUSEHOLD: HouseholdContextSnapshot = {
  todayIso: '2026-12-18',
  timezone: 'America/Los_Angeles',
  currentUserId: 1,
  members: [
    { userId: 1, displayName: 'Alex', username: 'household', role: 'admin' },
    { userId: 2, displayName: 'Jordan', username: 'household_partner', role: 'member' },
  ],
  labels: [
    { id: 10, name: 'Home Maintenance' },
    { id: 11, name: 'Kitchen' },
    { id: 12, name: 'Cleaning' },
  ],
  chores: [
    {
      id: 101,
      name: 'Take out trash & recycling',
      frequencyType: 'weekly',
      frequency: 1,
      nextDueDate: '2026-12-16T17:00:00Z',
      assignedTo: 1,
      assignStrategy: 'round_robin',
      priority: 2,
      isActive: true,
    },
    {
      id: 102,
      name: 'Wipe kitchen counters',
      frequencyType: 'daily',
      frequency: 1,
      nextDueDate: '2026-12-19T17:00:00Z',
      assignedTo: 2,
      assignStrategy: 'least_completed',
      priority: 3,
      isActive: true,
    },
  ],
};

describe('Donetick local household session bootstrap', () => {
  it('reuses a valid non-expired local token without issuing network calls', async () => {
    const storage = createMemoryStorage({
      token: 'existing-jwt-token',
      token_expiry: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });
    const fetchMock = vi.fn();

    const result = await ensureLocalHouseholdSession({
      storage,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(result).toEqual({
      ready: true,
      provisioned: false,
      token: 'existing-jwt-token',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('retries 503 during Go companion cold start and stores the issued JWT', async () => {
    const storage = createMemoryStorage();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'starting' }), { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'fresh-local-jwt',
            access_token_expiry: '2027-01-18T00:00:00Z',
            refresh_token_expiry: '2027-03-18T00:00:00Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    const result = await ensureLocalHouseholdSession({
      storage,
      fetchImpl: fetchMock as unknown as typeof fetch,
      retryDelayMs: 1,
      maxAttempts: 3,
      timezone: 'America/Los_Angeles',
    });

    expect(result.ready).toBe(true);
    expect(result.provisioned).toBe(true);
    expect(storage.getItem('token')).toBe('fresh-local-jwt');
    expect(storage.getItem('token_expiry')).toBe('2027-01-18T00:00:00Z');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Donetick AI Chore & Maintenance Planner adapter', () => {
  it('returns connection-required quietly without throwing when Nimi runtime is disconnected', async () => {
    const blocked = {
      ok: false as const,
      reason: 'not-connected' as const,
      reasonCode: 'NIMI_CONNECTION_REQUIRED' as const,
      slotId: PLANNER_SLOT_ID,
      prompted: true,
    };

    const result = await runChorePlannerStream({
      mode: 'draft',
      promptText: 'Replace water filter every 90 days',
      householdContext: SAMPLE_HOUSEHOLD,
      requireRuntime: vi.fn().mockResolvedValue(blocked) as never,
    });

    expect(result).toEqual({
      status: 'connection-required',
      blocked,
    });
  });

  it('streams natural-language chore draft and maps it to a valid Donetick CreateChore payload', async () => {
    const streamCancel = vi.fn();
    const scopeAbort = new AbortController();
    const chunks = [
      'Created a 90-day recurring filter replacement rotated fairly across Alex and Jordan.\n```json\n',
      JSON.stringify({
        name: 'Replace water filter',
        description: 'Swap cartridge and flush line for 2 minutes.',
        frequencyType: 'interval',
        frequency: 90,
        frequencyUnit: 'days',
        assignStrategy: 'least_completed',
        priority: 2,
        nextDueDate: '2026-12-20',
        isRolling: true,
        points: 20,
        assigneeIds: [1, 2],
        labelNames: ['Home Maintenance'],
        subTasks: ['Turn off valve', 'Replace cartridge'],
      }),
      '\n```',
    ];

    const fakeStream = {
      cancel: streamCancel,
      async *[Symbol.asyncIterator]() {
        for (const text of chunks) {
          yield { type: 'delta' as const, text };
        }
        yield { type: 'completed' as const };
      },
    };

    const streamTurn = vi.fn().mockResolvedValue(fakeStream);
    const deltas: string[] = [];

    const result = await runChorePlannerStream({
      mode: 'draft',
      promptText: 'Replace water filter every 90 days, rotate fairly between household members, high priority',
      householdContext: SAMPLE_HOUSEHOLD,
      onDelta: (acc) => deltas.push(acc),
      requireRuntime: vi.fn().mockResolvedValue({
        ok: true,
        scope: {
          signal: scopeAbort.signal,
          client: {
            ai: {
              text: { streamTurn },
            },
          },
        },
      }) as never,
    });

    expect(streamTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: { slotId: PLANNER_SLOT_ID },
      }),
    );
    expect(deltas.length).toBe(3);
    expect(result.status).toBe('completed');
    if (result.status !== 'completed') return;

    expect(result.draft).not.toBeNull();
    expect(result.draft?.name).toBe('Replace water filter');
    expect(result.draft?.frequencyType).toBe('interval');
    expect(result.draft?.frequency).toBe(90);
    expect(result.draft?.frequencyUnit).toBe('days');
    expect(result.draft?.assignStrategy).toBe('least_completed');
    expect(result.draft?.priority).toBe(2);
    expect(result.draft?.labelIds).toEqual([10]);
    expect(result.draft?.assigneeIds).toEqual([1, 2]);

    const payload = buildCreateChorePayload(result.draft!, SAMPLE_HOUSEHOLD);
    expect(payload.nextDueDate).toBe('2026-12-20T09:00:00Z');
    expect(payload.frequencyMetadata.unit).toBe('days');
    expect(payload.labelsV2).toEqual([{ id: 10 }]);
    expect(payload.assignees).toEqual([{ userId: 1 }, { userId: 2 }]);
    expect(payload.subTasks).toEqual([
      { name: 'Turn off valve', orderId: 1 },
      { name: 'Replace cartridge', orderId: 2 },
    ]);
  });

  it('builds grounded weekly household plan prompt with overdue items and member workload', () => {
    const messages = buildWeeklyPlanMessages('', SAMPLE_HOUSEHOLD);
    expect(messages[0]?.text).toContain('Alex: 1 active assigned chore(s)');
    expect(messages[0]?.text).toContain('Jordan: 1 active assigned chore(s)');
    expect(messages[0]?.text).toContain('Overdue Chores (1):');
    expect(messages[0]?.text).toContain('Take out trash & recycling');
    expect(messages[0]?.text).toContain('Due Within Next 7 Days (1):');

    const draftMessages = buildChoreDraftMessages('Clean fridge monthly', SAMPLE_HOUSEHOLD);
    expect(draftMessages[0]?.text).toContain('Home Maintenance (id=10)');
  });

  it('cancels active stream cleanly on user abort or transient scope disconnect without clearing household context', async () => {
    const streamCancel = vi.fn();
    const userAbort = new AbortController();
    const scopeAbort = new AbortController();
    const initialChoreCount = SAMPLE_HOUSEHOLD.chores.length;

    const fakeStream = {
      cancel: streamCancel,
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta' as const, text: 'Partial weekly plan...' };
        scopeAbort.abort();
        yield { type: 'delta' as const, text: 'Should not process after abort' };
      },
    };

    const result = await runChorePlannerStream({
      mode: 'plan',
      promptText: 'Weekly fairness summary',
      householdContext: SAMPLE_HOUSEHOLD,
      signal: userAbort.signal,
      requireRuntime: vi.fn().mockResolvedValue({
        ok: true,
        scope: {
          signal: scopeAbort.signal,
          client: {
            ai: {
              text: {
                streamTurn: vi.fn().mockResolvedValue(fakeStream),
              },
            },
          },
        },
      }) as never,
    });

    expect(streamCancel).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      status: 'canceled',
      text: 'Partial weekly plan...',
    });
    expect(SAMPLE_HOUSEHOLD.chores.length).toBe(initialChoreCount);
  });

  it('falls back to heuristic draft parsing when the model returns plain prose without JSON', () => {
    const draft = parseChoreDraftFromOutput(
      'I recommend replacing the water filter every 90 days.',
      SAMPLE_HOUSEHOLD,
      'Replace water filter every 90 days, rotate fairly between household members, high priority',
    );
    expect(draft).not.toBeNull();
    expect(draft?.frequencyType).toBe('interval');
    expect(draft?.frequency).toBe(90);
    expect(draft?.frequencyUnit).toBe('days');
    expect(draft?.assignStrategy).toBe('least_completed');
    expect(draft?.priority).toBe(2);
    expect(draft?.labelIds).toEqual([10]);
  });

  it('enforces confirm-only AI boundary: generation never mutates tasks and only explicit acceptance invokes createChore', async () => {
    const createChoreSpy = vi.fn().mockResolvedValue({ res: 42 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const snapshotBefore = structuredClone(SAMPLE_HOUSEHOLD);
    const scopeAbort = new AbortController();

    const fakeStream = {
      cancel: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'delta' as const,
          text: [
            'Suggested recurring chore draft.',
            '```json',
            JSON.stringify({
              name: 'Clean dryer lint trap',
              frequencyType: 'weekly',
              frequency: 1,
              assignStrategy: 'round_robin',
              priority: 2,
              nextDueDate: '2026-12-21',
              assigneeIds: [1, 2],
              labelNames: ['Home Maintenance'],
            }),
            '```',
          ].join('\n'),
        };
        yield { type: 'completed' as const };
      },
    };

    const streamResult = await runChorePlannerStream({
      mode: 'draft',
      promptText: 'Clean dryer lint trap every week, rotate fairly',
      householdContext: SAMPLE_HOUSEHOLD,
      requireRuntime: vi.fn().mockResolvedValue({
        ok: true,
        scope: {
          signal: scopeAbort.signal,
          client: {
            ai: {
              text: {
                streamTurn: vi.fn().mockResolvedValue(fakeStream),
              },
            },
          },
        },
      }) as never,
    });

    // AI generation MUST strictly produce a preview draft and NEVER create or mutate chores.
    expect(streamResult.status).toBe('completed');
    expect(createChoreSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(SAMPLE_HOUSEHOLD).toEqual(snapshotBefore);

    if (streamResult.status !== 'completed') return;
    expect(streamResult.draft).not.toBeNull();

    // Empty / discarded drafts cannot be committed.
    await expect(commitAcceptedChoreDraft(null, SAMPLE_HOUSEHOLD, createChoreSpy)).rejects.toThrow(
      'Cannot save an empty chore draft.',
    );
    await expect(
      commitAcceptedChoreDraft({ ...streamResult.draft!, name: '   ' }, SAMPLE_HOUSEHOLD, createChoreSpy),
    ).rejects.toThrow('Cannot save an empty chore draft.');
    expect(createChoreSpy).not.toHaveBeenCalled();

    // Only explicit user acceptance commits the reviewed draft payload.
    const editedDraft = {
      ...streamResult.draft!,
      name: 'Clean dryer lint trap & vent',
    };
    const committed = await commitAcceptedChoreDraft(editedDraft, SAMPLE_HOUSEHOLD, createChoreSpy);
    expect(createChoreSpy).toHaveBeenCalledTimes(1);
    expect(committed.payload.name).toBe('Clean dryer lint trap & vent');
    expect(committed.payload.frequencyType).toBe('weekly');
    expect(committed.payload.assignStrategy).toBe('round_robin');
    expect(committed.response).toEqual({ res: 42 });
  });
});
