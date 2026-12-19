import type { DeprecationEntry, Level, LicenceFlipEntry } from './types.ts';

export const RULES = {
  TW001: 'Model past shutdown date',
  TW002: 'Model shutdown approaching',
  TW003: 'Model shutdown scheduled',
  TW101: 'Dependency licence change',
  TW102: 'Dependency licence change (informational)',
  TW900: 'Feed signature invalid',
  TW901: 'Feed bundle is stale',
  TW910: 'Licence key required',
  TW911: 'Licence key invalid',
} as const;

export type RuleCode = keyof typeof RULES;

const DAY_MS = 86_400_000;

function utcDay(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Whole days from `today` until `date` (negative when in the past). */
export function daysUntil(today: string, date: string): number {
  return Math.round((utcDay(date) - utcDay(today)) / DAY_MS);
}

export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function parseWarnDays(input: string): number[] {
  const days = input
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  return [...new Set(days.length ? days : [90, 30, 7])].sort((a, b) => a - b);
}

export interface DeprecationVerdict {
  rule: RuleCode;
  level: Level;
  days: number;
  window: number | null;
}

export function classifyDeprecation(
  entry: DeprecationEntry,
  today: string,
  warnDays: number[],
  failOnShutdown: boolean,
): DeprecationVerdict {
  const days = daysUntil(today, entry.shutdown_date);
  if (days <= 0) {
    return { rule: 'TW001', level: failOnShutdown ? 'error' : 'warning', days, window: null };
  }
  const sorted = [...warnDays].sort((a, b) => a - b);
  const window = sorted.find((w) => days <= w);
  if (window !== undefined) return { rule: 'TW002', level: 'warning', days, window };
  return { rule: 'TW003', level: 'notice', days, window: null };
}

export function classifyLicenceFlip(
  flip: LicenceFlipEntry,
  failOnLicenceFlip: boolean,
): { rule: RuleCode; level: Level } {
  if (flip.severity === 'info') return { rule: 'TW102', level: 'notice' };
  return { rule: 'TW101', level: failOnLicenceFlip ? 'error' : 'warning' };
}

export function describeDays(days: number): string {
  if (days === 0) return 'today';
  if (days < 0) return `${-days} day${days === -1 ? '' : 's'} ago`;
  return `in ${days} day${days === 1 ? '' : 's'}`;
}
