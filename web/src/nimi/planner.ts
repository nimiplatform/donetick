import {
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  type NimiRequireRuntimeBlockedResult,
} from '@nimiplatform/app-shell';
import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk';

export const PLANNER_SLOT_ID = 'planner';

export type PlannerMode = 'draft' | 'plan';

export type ChoreFrequencyType =
  | 'once'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'yearly'
  | 'interval'
  | 'days_of_the_week'
  | 'no_repeat';

export type ChoreIntervalUnit = 'hours' | 'days' | 'weeks' | 'months' | 'years';

export type ChoreAssignStrategy =
  | 'round_robin'
  | 'least_completed'
  | 'least_assigned'
  | 'random'
  | 'random_except_last_assigned'
  | 'keep_last_assigned'
  | 'no_assignee';

export interface HouseholdMemberContext {
  readonly userId: number;
  readonly displayName: string;
  readonly username?: string;
  readonly role?: string;
}

export interface HouseholdLabelContext {
  readonly id: number;
  readonly name: string;
  readonly color?: string;
}

export interface HouseholdChoreSummary {
  readonly id: number;
  readonly name: string;
  readonly frequencyType: string;
  readonly frequency: number;
  readonly frequencyUnit?: string;
  readonly nextDueDate: string | null;
  readonly assignedTo: number | null;
  readonly assignStrategy: string;
  readonly priority: number;
  readonly isActive: boolean;
  readonly labels?: readonly string[];
}

export interface HouseholdContextSnapshot {
  readonly todayIso: string;
  readonly timezone: string;
  readonly currentUserId: number | null;
  readonly members: readonly HouseholdMemberContext[];
  readonly labels: readonly HouseholdLabelContext[];
  readonly chores: readonly HouseholdChoreSummary[];
}

export interface ParsedChoreDraft {
  readonly name: string;
  readonly description: string;
  readonly frequencyType: ChoreFrequencyType;
  readonly frequency: number;
  readonly frequencyUnit?: ChoreIntervalUnit;
  readonly days?: readonly string[];
  readonly assignStrategy: ChoreAssignStrategy;
  readonly priority: number;
  readonly nextDueDate: string;
  readonly isRolling: boolean;
  readonly points: number;
  readonly assigneeIds: readonly number[];
  readonly assignedTo: number | null;
  readonly labelIds: readonly number[];
  readonly labelNames: readonly string[];
  readonly subTasks: readonly string[];
}

export interface DonetickCreateChorePayload {
  readonly name: string;
  readonly description: string;
  readonly frequencyType: ChoreFrequencyType;
  readonly frequency: number;
  readonly frequencyMetadata: {
    readonly unit?: ChoreIntervalUnit;
    readonly days?: readonly string[];
    readonly timezone: string;
  };
  readonly nextDueDate: string;
  readonly isRolling: boolean;
  readonly assignStrategy: ChoreAssignStrategy;
  readonly assignedTo: number | null;
  readonly assignees: ReadonlyArray<{ readonly userId: number }>;
  readonly isActive: boolean;
  readonly isPrivate: boolean;
  readonly notification: boolean;
  readonly priority: number;
  readonly points: number;
  readonly labelsV2: ReadonlyArray<{ readonly id: number }>;
  readonly subTasks?: ReadonlyArray<{ readonly name: string; readonly orderId: number }>;
}

export type PlannerStreamRunResult =
  | {
      readonly status: 'completed';
      readonly text: string;
      readonly draft: ParsedChoreDraft | null;
    }
  | {
      readonly status: 'canceled';
      readonly text: string;
    }
  | {
      readonly status: 'connection-required';
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
      readonly text: string;
    };

const VALID_FREQUENCY_TYPES = new Set<ChoreFrequencyType>([
  'once',
  'daily',
  'weekly',
  'monthly',
  'yearly',
  'interval',
  'days_of_the_week',
  'no_repeat',
]);

const VALID_INTERVAL_UNITS = new Set<ChoreIntervalUnit>([
  'hours',
  'days',
  'weeks',
  'months',
  'years',
]);

const VALID_ASSIGN_STRATEGIES = new Set<ChoreAssignStrategy>([
  'round_robin',
  'least_completed',
  'least_assigned',
  'random',
  'random_except_last_assigned',
  'keep_last_assigned',
  'no_assignee',
]);

const VALID_WEEKDAYS = new Set<string>([
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]);

const PRIORITY_LABELS: Record<number, string> = {
  0: 'No Priority',
  1: 'P1 Urgent',
  2: 'P2 High',
  3: 'P3 Medium',
  4: 'P4 Low',
};

const STRATEGY_LABELS: Record<string, string> = {
  round_robin: 'Round-Robin Rotation',
  least_completed: 'Fair (Least Completed)',
  least_assigned: 'Fair (Least Assigned)',
  random: 'Random Rotation',
  random_except_last_assigned: 'Random (Skip Last)',
  keep_last_assigned: 'Keep Assigned',
  no_assignee: 'Unassigned',
};

export function formatPriorityLabel(priority: number): string {
  return PRIORITY_LABELS[priority] ?? PRIORITY_LABELS[0]!;
}

export function formatAssignStrategyLabel(strategy: string): string {
  return STRATEGY_LABELS[strategy] ?? strategy;
}

export function formatRecurrenceLabel(draft: Pick<ParsedChoreDraft, 'frequencyType' | 'frequency' | 'frequencyUnit' | 'days'>): string {
  const n = Math.max(1, draft.frequency || 1);
  switch (draft.frequencyType) {
    case 'once':
    case 'no_repeat':
      return 'One-time task';
    case 'daily':
      return n === 1 ? 'Every day' : `Every ${n} days`;
    case 'weekly':
      return n === 1 ? 'Every week' : `Every ${n} weeks`;
    case 'monthly':
      return n === 1 ? 'Every month' : `Every ${n} months`;
    case 'yearly':
      return n === 1 ? 'Every year' : `Every ${n} years`;
    case 'interval': {
      const unit = draft.frequencyUnit ?? 'days';
      const singular = unit.endsWith('s') ? unit.slice(0, -1) : unit;
      return n === 1 ? `Every ${singular}` : `Every ${n} ${unit}`;
    }
    case 'days_of_the_week':
      return draft.days && draft.days.length > 0
        ? `Weekly on ${draft.days.join(', ')}`
        : 'Weekly';
    default:
      return `${draft.frequencyType} (${n})`;
  }
}

export function buildChoreDraftMessages(
  promptText: string,
  household: HouseholdContextSnapshot,
): NimiLocalAppTextMessage[] {
  const memberLines = household.members.length > 0
    ? household.members.map((m) => `- ${m.displayName} (userId=${m.userId})`).join('\n')
    : '- Household Member (userId=1)';

  const labelLines = household.labels.length > 0
    ? household.labels.map((l) => `- ${l.name} (id=${l.id})`).join('\n')
    : '- Home Maintenance\n- Kitchen\n- Cleaning';

  const systemText = [
    'You are the Donetick AI Chore & Maintenance Planner.',
    'Convert the user\'s plain-language household chore or maintenance request into a single structured Donetick task grounded in their real household members and labels.',
    `Today's date is ${household.todayIso} (timezone: ${household.timezone}).`,
    '',
    'Household Members:',
    memberLines,
    '',
    'Available Labels:',
    labelLines,
    '',
    'Priority scale in Donetick: 1 = Urgent (P1), 2 = High (P2), 3 = Medium (P3), 4 = Low (P4), 0 = None.',
    'Fair rotation strategies: "round_robin" (take turns), "least_completed" (rotate fairly by fewest completions), "least_assigned", "keep_last_assigned", "random_except_last_assigned", "no_assignee".',
    'For intervals like "every 90 days" or "every 6 months", use frequencyType="interval", frequency=90, frequencyUnit="days".',
    '',
    'Respond with ONE concise confirmation sentence followed by a fenced ```json block with this exact schema:',
    '{',
    '  "name": "Replace water filter",',
    '  "description": "Flush new cartridge for 2 minutes after installation.",',
    '  "frequencyType": "interval",',
    '  "frequency": 90,',
    '  "frequencyUnit": "days",',
    '  "assignStrategy": "least_completed",',
    '  "priority": 2,',
    '  "nextDueDate": "YYYY-MM-DD",',
    '  "isRolling": true,',
    '  "points": 20,',
    '  "assigneeIds": [1, 2],',
    '  "labelNames": ["Home Maintenance"],',
    '  "subTasks": ["Turn off supply valve", "Swap filter cartridge", "Flush water line"]',
    '}',
  ].join('\n');

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: promptText.trim() },
  ];
}

export function buildWeeklyPlanMessages(
  promptText: string,
  household: HouseholdContextSnapshot,
): NimiLocalAppTextMessage[] {
  const memberById = new Map<number, string>();
  for (const m of household.members) {
    memberById.set(m.userId, m.displayName);
  }

  const todayMs = Date.parse(`${household.todayIso}T00:00:00Z`);
  const sevenDaysMs = todayMs + 7 * 24 * 60 * 60 * 1000;

  const overdueLines: string[] = [];
  const upcomingLines: string[] = [];
  const laterLines: string[] = [];
  const assignedCounts = new Map<string, number>();

  for (const m of household.members) {
    assignedCounts.set(m.displayName, 0);
  }

  for (const chore of household.chores.filter((c) => c.isActive !== false)) {
    const assigneeName = chore.assignedTo != null
      ? (memberById.get(chore.assignedTo) ?? `Member #${chore.assignedTo}`)
      : 'Unassigned';
    assignedCounts.set(assigneeName, (assignedCounts.get(assigneeName) ?? 0) + 1);

    const dueLabel = chore.nextDueDate ? chore.nextDueDate.slice(0, 10) : 'No due date';
    const line = `- ${chore.name} | due: ${dueLabel} | assigned: ${assigneeName} | strategy: ${chore.assignStrategy} | priority: ${formatPriorityLabel(chore.priority)} | cadence: ${chore.frequencyType} (${chore.frequency})`;

    if (chore.nextDueDate) {
      const dueMs = Date.parse(chore.nextDueDate);
      if (!Number.isNaN(dueMs) && dueMs < todayMs) {
        overdueLines.push(line);
      } else if (!Number.isNaN(dueMs) && dueMs <= sevenDaysMs) {
        upcomingLines.push(line);
      } else {
        laterLines.push(line);
      }
    } else {
      laterLines.push(line);
    }
  }

  const workloadLines = [...assignedCounts.entries()]
    .map(([name, count]) => `- ${name}: ${count} active assigned chore(s)`)
    .join('\n') || '- No active household members';

  const systemText = [
    'You are the Donetick AI Chore & Maintenance Planner providing a grounded Weekly Household Plan and Rotation Fairness Summary.',
    `Today is ${household.todayIso} (timezone: ${household.timezone}).`,
    'Base every recommendation strictly on the live local Donetick database snapshot below. Do not invent chores or people.',
    'Organize your response clearly into: 1) Overdue & Urgent Focus, 2) 7-Day Household Schedule, 3) Fair Rotation & Workload Balance.',
    '',
    'Household Workload Distribution:',
    workloadLines,
    '',
    `Overdue Chores (${overdueLines.length}):`,
    overdueLines.join('\n') || '- None',
    '',
    `Due Within Next 7 Days (${upcomingLines.length}):`,
    upcomingLines.join('\n') || '- None',
    '',
    `Later / Unscheduled Active Chores (${laterLines.length}):`,
    laterLines.slice(0, 20).join('\n') || '- None',
  ].join('\n');

  const question = promptText.trim()
    || 'Summarize our overdue and upcoming chores for this week, and check whether rotation workload is balanced fairly across household members.';

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: question },
  ];
}

function normalizeText(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/gu, ' ').trim();
}

function extractJsonObjectFromText(rawText: string): Record<string, unknown> | null {
  const fencedMatches = [...rawText.matchAll(/```(?:json)?\s*([\s\S]*?)```/giu)];
  for (const match of fencedMatches) {
    const body = match[1]?.trim();
    if (!body) continue;
    try {
      const parsed = JSON.parse(body);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next block.
    }
  }

  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(rawText.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function normalizePriority(raw: unknown, hintText: string): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 4) {
    return raw;
  }
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === '1' || lower === 'p1' || lower === 'urgent' || lower === 'critical') return 1;
    if (lower === '2' || lower === 'p2' || lower === 'high') return 2;
    if (lower === '3' || lower === 'p3' || lower === 'medium' || lower === 'normal') return 3;
    if (lower === '4' || lower === 'p4' || lower === 'low') return 4;
    if (lower === '0' || lower === 'none') return 0;
  }
  if (/\b(urgent|p1|critical|emergency|紧急)\b/iu.test(hintText)) return 1;
  if (/\b(high priority|high|p2|important|高优先级|重要)\b/iu.test(hintText)) return 2;
  if (/\b(medium|p3|moderate|中优先级)\b/iu.test(hintText)) return 3;
  if (/\b(low priority|low|p4|低优先级)\b/iu.test(hintText)) return 4;
  return 0;
}

function normalizeAssignStrategy(
  raw: unknown,
  hintText: string,
  memberCount: number,
): ChoreAssignStrategy {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase() as ChoreAssignStrategy;
    if (VALID_ASSIGN_STRATEGIES.has(lower)) {
      if (memberCount === 0 && lower !== 'no_assignee') {
        return 'no_assignee';
      }
      return lower;
    }
  }
  if (memberCount === 0) {
    return 'no_assignee';
  }
  if (/\b(fair|fairly|least completed|balance|公平|最少完成)\b/iu.test(hintText)) {
    return 'least_completed';
  }
  if (/\b(rotate|rotation|take turns|round robin|轮班|轮流)\b/iu.test(hintText)) {
    return 'round_robin';
  }
  if (/\b(random|随机)\b/iu.test(hintText)) {
    return 'random_except_last_assigned';
  }
  return memberCount > 1 ? 'round_robin' : 'keep_last_assigned';
}

function inferFrequencyFromText(hintText: string): {
  frequencyType: ChoreFrequencyType;
  frequency: number;
  frequencyUnit?: ChoreIntervalUnit;
} {
  const intervalMatch = hintText.match(/(?:every|每)\s*(\d+)\s*(hours?|days?|weeks?|months?|years?|小时|天|周|月|年)/iu);
  if (intervalMatch?.[1] && intervalMatch[2]) {
    const count = Math.max(1, Number.parseInt(intervalMatch[1], 10));
    const unitRaw = intervalMatch[2].toLowerCase();
    if (unitRaw.startsWith('hour') || unitRaw === '小时') {
      return { frequencyType: 'interval', frequency: count, frequencyUnit: 'hours' };
    }
    if (unitRaw.startsWith('day') || unitRaw === '天') {
      return count === 1
        ? { frequencyType: 'daily', frequency: 1 }
        : { frequencyType: 'interval', frequency: count, frequencyUnit: 'days' };
    }
    if (unitRaw.startsWith('week') || unitRaw === '周') {
      return count === 1
        ? { frequencyType: 'weekly', frequency: 1 }
        : { frequencyType: 'interval', frequency: count, frequencyUnit: 'weeks' };
    }
    if (unitRaw.startsWith('month') || unitRaw === '月') {
      return count === 1
        ? { frequencyType: 'monthly', frequency: 1 }
        : { frequencyType: 'interval', frequency: count, frequencyUnit: 'months' };
    }
    if (unitRaw.startsWith('year') || unitRaw === '年') {
      return count === 1
        ? { frequencyType: 'yearly', frequency: 1 }
        : { frequencyType: 'interval', frequency: count, frequencyUnit: 'years' };
    }
  }
  if (/\b(daily|every day|每天)\b/iu.test(hintText)) return { frequencyType: 'daily', frequency: 1 };
  if (/\b(weekly|every week|每周)\b/iu.test(hintText)) return { frequencyType: 'weekly', frequency: 1 };
  if (/\b(monthly|every month|每月)\b/iu.test(hintText)) return { frequencyType: 'monthly', frequency: 1 };
  if (/\b(yearly|annual|annually|every year|每年)\b/iu.test(hintText)) return { frequencyType: 'yearly', frequency: 1 };
  return { frequencyType: 'once', frequency: 1 };
}

function normalizeIsoDate(raw: unknown, fallbackIso: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const datePrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/u);
    if (datePrefix?.[1]) {
      return datePrefix[1];
    }
  }
  return fallbackIso;
}

function matchLabels(
  candidateNames: readonly string[],
  hintText: string,
  available: readonly HouseholdLabelContext[],
): { ids: number[]; names: string[] } {
  const matchedIds = new Set<number>();
  const matchedNames: string[] = [];

  for (const name of candidateNames) {
    const needle = normalizeText(name);
    if (!needle) continue;
    const found = available.find((l) => {
      const normalized = normalizeText(l.name);
      return normalized === needle || normalized.includes(needle) || needle.includes(normalized);
    });
    if (found && !matchedIds.has(found.id)) {
      matchedIds.add(found.id);
      matchedNames.push(found.name);
    }
  }

  if (matchedIds.size === 0 && available.length > 0) {
    const hintRules: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
      [/filter|hvac|smoke|detector|gutter|furnace|boiler|maintenance|appliance|滤芯|维护|检修/iu, ['home maintenance', 'maintenance']],
      [/kitchen|dish|fridge|sink|stove|oven|trash|厨房|洗碗|垃圾/iu, ['kitchen']],
      [/vacuum|mop|clean|bathroom|laundry|sweep|dust|打扫|清洁|吸尘/iu, ['cleaning']],
    ];
    for (const [pattern, targets] of hintRules) {
      if (!pattern.test(hintText)) continue;
      for (const target of targets) {
        const found = available.find((l) => normalizeText(l.name) === target || normalizeText(l.name).includes(target));
        if (found && !matchedIds.has(found.id)) {
          matchedIds.add(found.id);
          matchedNames.push(found.name);
        }
      }
    }
  }

  return { ids: [...matchedIds], names: matchedNames };
}

function resolveAssignees(
  rawIds: unknown,
  strategy: ChoreAssignStrategy,
  household: HouseholdContextSnapshot,
): { assigneeIds: number[]; assignedTo: number | null } {
  if (strategy === 'no_assignee' || household.members.length === 0) {
    return { assigneeIds: [], assignedTo: null };
  }

  const validMemberIds = new Set(household.members.map((m) => m.userId));
  const selected: number[] = [];

  if (Array.isArray(rawIds)) {
    for (const entry of rawIds) {
      const id = typeof entry === 'number' ? entry : Number.parseInt(String(entry), 10);
      if (Number.isInteger(id) && validMemberIds.has(id) && !selected.includes(id)) {
        selected.push(id);
      }
    }
  }

  if (selected.length === 0) {
    for (const member of household.members) {
      selected.push(member.userId);
    }
  }

  const assignedTo = household.currentUserId != null && selected.includes(household.currentUserId)
    ? household.currentUserId
    : (selected[0] ?? null);

  return { assigneeIds: selected, assignedTo };
}

function deriveTitleFromPrompt(prompt: string): string {
  const cleaned = prompt
    .replace(/\b(every\s+\d+\s+(?:hours?|days?|weeks?|months?|years?)|daily|weekly|monthly|yearly|rotate.*|high priority|urgent|medium priority|low priority)\b/giu, '')
    .replace(/[,;.]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const base = cleaned || prompt.trim() || 'Household chore';
  return base.slice(0, 100);
}

export function parseChoreDraftFromOutput(
  rawOutput: string,
  household: HouseholdContextSnapshot,
  fallbackPrompt = '',
): ParsedChoreDraft | null {
  const parsedJson = extractJsonObjectFromText(rawOutput);
  const contextText = `${fallbackPrompt} ${rawOutput}`;

  if (parsedJson) {
    const name = typeof parsedJson['name'] === 'string' && parsedJson['name'].trim()
      ? parsedJson['name'].trim().slice(0, 120)
      : deriveTitleFromPrompt(fallbackPrompt);
    if (!name) {
      return null;
    }

    const inferred = inferFrequencyFromText(contextText);
    const rawFreqType = typeof parsedJson['frequencyType'] === 'string'
      ? parsedJson['frequencyType'].trim().toLowerCase() as ChoreFrequencyType
      : inferred.frequencyType;
    let frequencyType: ChoreFrequencyType = VALID_FREQUENCY_TYPES.has(rawFreqType)
      ? rawFreqType
      : inferred.frequencyType;

    const rawFreq = typeof parsedJson['frequency'] === 'number'
      ? Math.round(parsedJson['frequency'])
      : typeof parsedJson['frequency'] === 'string'
        ? Number.parseInt(parsedJson['frequency'], 10)
        : inferred.frequency;
    const frequency = Number.isFinite(rawFreq) && rawFreq >= 1 ? rawFreq : inferred.frequency;

    let frequencyUnit: ChoreIntervalUnit | undefined;
    if (frequencyType === 'interval') {
      const candidateUnit = typeof parsedJson['frequencyUnit'] === 'string'
        ? parsedJson['frequencyUnit'].trim().toLowerCase() as ChoreIntervalUnit
        : inferred.frequencyUnit;
      frequencyUnit = candidateUnit && VALID_INTERVAL_UNITS.has(candidateUnit) ? candidateUnit : 'days';
    }

    let days: string[] | undefined;
    if (frequencyType === 'days_of_the_week') {
      if (Array.isArray(parsedJson['days'])) {
        days = parsedJson['days']
          .map((d) => String(d).trim())
          .filter((d) => VALID_WEEKDAYS.has(d));
      }
      if (!days || days.length === 0) {
        frequencyType = 'weekly';
        days = undefined;
      }
    }

    const assignStrategy = normalizeAssignStrategy(
      parsedJson['assignStrategy'],
      contextText,
      household.members.length,
    );
    const { assigneeIds, assignedTo } = resolveAssignees(
      parsedJson['assigneeIds'],
      assignStrategy,
      household,
    );

    const priority = normalizePriority(parsedJson['priority'], contextText);
    const nextDueDate = normalizeIsoDate(parsedJson['nextDueDate'], household.todayIso);
    const isRolling = typeof parsedJson['isRolling'] === 'boolean'
      ? parsedJson['isRolling']
      : frequencyType !== 'once' && frequencyType !== 'no_repeat';
    const rawPoints = typeof parsedJson['points'] === 'number' ? Math.round(parsedJson['points']) : 15;
    const points = Number.isFinite(rawPoints) && rawPoints > 0 && rawPoints <= 500 ? rawPoints : 15;
    const description = typeof parsedJson['description'] === 'string'
      ? parsedJson['description'].trim().slice(0, 500)
      : '';

    const rawLabelNames = Array.isArray(parsedJson['labelNames'])
      ? parsedJson['labelNames'].map((l) => String(l).trim()).filter(Boolean)
      : [];
    const matchedLabels = matchLabels(rawLabelNames, contextText, household.labels);

    const subTasks = Array.isArray(parsedJson['subTasks'])
      ? parsedJson['subTasks']
          .map((s) => String(s).trim())
          .filter(Boolean)
          .slice(0, 8)
      : [];

    return {
      name,
      description,
      frequencyType,
      frequency,
      ...(frequencyUnit ? { frequencyUnit } : {}),
      ...(days ? { days } : {}),
      assignStrategy,
      priority,
      nextDueDate,
      isRolling,
      points,
      assigneeIds,
      assignedTo,
      labelIds: matchedLabels.ids,
      labelNames: matchedLabels.names,
      subTasks,
    };
  }

  if (!fallbackPrompt.trim()) {
    return null;
  }

  const inferred = inferFrequencyFromText(fallbackPrompt);
  const assignStrategy = normalizeAssignStrategy(undefined, fallbackPrompt, household.members.length);
  const { assigneeIds, assignedTo } = resolveAssignees(undefined, assignStrategy, household);
  const matchedLabels = matchLabels([], fallbackPrompt, household.labels);

  return {
    name: deriveTitleFromPrompt(fallbackPrompt),
    description: fallbackPrompt.trim().slice(0, 500),
    frequencyType: inferred.frequencyType,
    frequency: inferred.frequency,
    ...(inferred.frequencyUnit ? { frequencyUnit: inferred.frequencyUnit } : {}),
    assignStrategy,
    priority: normalizePriority(undefined, fallbackPrompt),
    nextDueDate: household.todayIso,
    isRolling: inferred.frequencyType !== 'once' && inferred.frequencyType !== 'no_repeat',
    points: 15,
    assigneeIds,
    assignedTo,
    labelIds: matchedLabels.ids,
    labelNames: matchedLabels.names,
    subTasks: [],
  };
}

export function buildCreateChorePayload(
  draft: ParsedChoreDraft,
  household: Pick<HouseholdContextSnapshot, 'timezone'>,
): DonetickCreateChorePayload {
  const dueIso = /^\d{4}-\d{2}-\d{2}$/u.test(draft.nextDueDate)
    ? `${draft.nextDueDate}T09:00:00Z`
    : draft.nextDueDate;

  const isNoAssignee = draft.assignStrategy === 'no_assignee' || draft.assigneeIds.length === 0;
  const assignStrategy: ChoreAssignStrategy = isNoAssignee ? 'no_assignee' : draft.assignStrategy;
  const assignees = isNoAssignee ? [] : draft.assigneeIds.map((userId) => ({ userId }));
  const assignedTo = isNoAssignee
    ? null
    : (draft.assignedTo != null && draft.assigneeIds.includes(draft.assignedTo)
        ? draft.assignedTo
        : (draft.assigneeIds[0] ?? null));

  const frequencyMetadata: { unit?: ChoreIntervalUnit; days?: readonly string[]; timezone: string } = {
    timezone: household.timezone || 'UTC',
    ...(draft.frequencyType === 'interval' ? { unit: draft.frequencyUnit ?? 'days' } : {}),
    ...(draft.frequencyType === 'days_of_the_week' && draft.days?.length ? { days: draft.days } : {}),
  };

  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    frequencyType: draft.frequencyType,
    frequency: Math.max(1, Math.round(draft.frequency || 1)),
    frequencyMetadata,
    nextDueDate: dueIso,
    isRolling: draft.isRolling,
    assignStrategy,
    assignedTo,
    assignees,
    isActive: true,
    isPrivate: false,
    notification: false,
    priority: draft.priority,
    points: draft.points,
    labelsV2: draft.labelIds.map((id) => ({ id })),
    ...(draft.subTasks.length > 0
      ? {
          subTasks: draft.subTasks.map((step, index) => ({
            name: step,
            orderId: index + 1,
          })),
        }
      : {}),
  };
}

export interface CommitAcceptedChoreDraftResult<TResponse> {
  readonly payload: DonetickCreateChorePayload;
  readonly response: TResponse;
}

/**
 * Explicit user-confirmation boundary for AI chore suggestions.
 * AI generation (`runChorePlannerStream`) strictly returns a preview draft and
 * must never create or mutate Donetick chores automatically; callers invoke
 * this helper only after explicit user acceptance.
 */
export async function commitAcceptedChoreDraft<TResponse>(
  draft: ParsedChoreDraft | null,
  household: Pick<HouseholdContextSnapshot, 'timezone'>,
  createChore: (payload: DonetickCreateChorePayload) => Promise<TResponse>,
): Promise<CommitAcceptedChoreDraftResult<TResponse>> {
  if (!draft || !draft.name.trim()) {
    throw new Error('Cannot save an empty chore draft.');
  }
  const payload = buildCreateChorePayload(draft, household);
  const response = await createChore(payload);
  return { payload, response };
}

export interface RunChorePlannerStreamOptions {
  readonly mode: PlannerMode;
  readonly promptText: string;
  readonly householdContext: HouseholdContextSnapshot;
  readonly signal?: AbortSignal;
  readonly onDelta?: (accumulatedText: string) => void;
  readonly requireRuntime?: typeof requireNimiRuntime;
}

export async function runChorePlannerStream(
  options: RunChorePlannerStreamOptions,
): Promise<PlannerStreamRunResult> {
  const requireRuntime = options.requireRuntime ?? requireNimiRuntime;
  const runtimeResult = await requireRuntime({
    feature: 'AI Chore & Maintenance Planner',
    action: 'ai',
    slotId: PLANNER_SLOT_ID,
  });

  if (isNimiConnectionRequiredResult(runtimeResult)) {
    return {
      status: 'connection-required',
      blocked: runtimeResult,
    };
  }

  if (!runtimeResult.ok) {
    return {
      status: 'failed',
      message: 'Nimi Runtime is unavailable.',
      text: '',
    };
  }

  const { scope } = runtimeResult;
  const messages = options.mode === 'draft'
    ? buildChoreDraftMessages(options.promptText, options.householdContext)
    : buildWeeklyPlanMessages(options.promptText, options.householdContext);

  if (options.signal?.aborted || scope.signal.aborted) {
    return { status: 'canceled', text: '' };
  }

  const stream = await scope.client.ai.text.streamTurn({
    selection: { slotId: PLANNER_SLOT_ID },
    messages,
    temperature: options.mode === 'draft' ? 0.15 : 0.4,
    maxTokens: 1200,
  });

  let accumulated = '';
  let canceled = false;

  const cancelStream = (): void => {
    if (canceled) return;
    canceled = true;
    void Promise.resolve(stream.cancel()).catch(() => undefined);
  };

  options.signal?.addEventListener('abort', cancelStream, { once: true });
  scope.signal.addEventListener('abort', cancelStream, { once: true });

  try {
    for await (const event of stream) {
      if (canceled || options.signal?.aborted || scope.signal.aborted) {
        cancelStream();
        return { status: 'canceled', text: accumulated };
      }

      if (event.type === 'delta') {
        accumulated += event.text;
        options.onDelta?.(accumulated);
      } else if (event.type === 'failed') {
        return {
          status: 'failed',
          message: event.actionHint || event.reasonCode || 'AI generation failed.',
          text: accumulated,
        };
      } else if (event.type === 'completed') {
        break;
      }
    }

    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: accumulated };
    }

    const draft = options.mode === 'draft'
      ? parseChoreDraftFromOutput(accumulated, options.householdContext, options.promptText)
      : null;

    return {
      status: 'completed',
      text: accumulated,
      draft,
    };
  } catch (error) {
    if (canceled || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: accumulated };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : 'AI request failed.',
      text: accumulated,
    };
  } finally {
    options.signal?.removeEventListener('abort', cancelStream);
    scope.signal.removeEventListener('abort', cancelStream);
  }
}
