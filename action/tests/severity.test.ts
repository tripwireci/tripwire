import { describe, expect, it } from 'vitest';
import { annotation, escapeData, renderSummary, renderTable } from '../src/report.ts';
import { classifyDeprecation, classifyLicenceFlip, daysUntil, parseWarnDays } from '../src/severity.ts';
import type { DeprecationEntry, Finding } from '../src/types.ts';

const entry = (shutdown_date: string): DeprecationEntry => ({
  provider: 'openai', model_id: 'm-1', shutdown_date, source_url: 'https://x', replacement: 'm-2',
});
const W = [90, 30, 7];

describe('date thresholds', () => {
  it('counts whole UTC days', () => {
    expect(daysUntil('2025-06-01', '2025-06-08')).toBe(7);
    expect(daysUntil('2025-06-01', '2025-05-31')).toBe(-1);
    expect(daysUntil('2024-02-28', '2024-03-01')).toBe(2);
    expect(daysUntil('2025-03-29', '2025-03-31')).toBe(2); // across a DST change
  });

  it.each([
    ['2025-05-01', 'TW001', 'error', null],
    ['2025-06-01', 'TW001', 'error', null],
    ['2025-06-02', 'TW002', 'warning', 7],
    ['2025-06-08', 'TW002', 'warning', 7],
    ['2025-06-09', 'TW002', 'warning', 30],
    ['2025-07-01', 'TW002', 'warning', 30],
    ['2025-07-02', 'TW002', 'warning', 90],
    ['2025-08-30', 'TW002', 'warning', 90],
    ['2025-08-31', 'TW003', 'notice', null],
  ])('shutdown %s -> %s %s (window %s)', (date, rule, level, window) => {
    const v = classifyDeprecation(entry(date), '2025-06-01', W, true);
    expect([v.rule, v.level, v.window]).toEqual([rule, level, window]);
  });

  it('downgrades past shutdowns to warnings when fail-on-shutdown is false', () => {
    expect(classifyDeprecation(entry('2025-01-01'), '2025-06-01', W, false).level).toBe('warning');
  });

  it('parses warn-days input', () => {
    expect(parseWarnDays('90,30,7')).toEqual([7, 30, 90]);
    expect(parseWarnDays(' 14 , x, 60 ')).toEqual([14, 60]);
    expect(parseWarnDays('')).toEqual([7, 30, 90]);
  });

  it('licence flip levels follow config and feed severity', () => {
    const base = {
      ecosystem: 'npm' as const, package: 'p', from_version: '1', to_version: '2', from_licence: 'MIT',
      to_licence: 'BUSL-1.1', detected_date: '2025-01-01', source_url: 'https://x',
    };
    expect(classifyLicenceFlip({ ...base, severity: 'high' }, true)).toEqual({ rule: 'TW101', level: 'error' });
    expect(classifyLicenceFlip({ ...base, severity: 'medium' }, false)).toEqual({ rule: 'TW101', level: 'warning' });
    expect(classifyLicenceFlip({ ...base, severity: 'info' }, true)).toEqual({ rule: 'TW102', level: 'notice' });
  });
});

describe('reporting', () => {
  const f: Finding = {
    rule: 'TW002', level: 'warning', kind: 'model', subject: 'gpt-4-32k', file: 'src/a,b.py', line: 3, col: 9,
    title: 'Model shutdown approaching', message: 'line1\nline2 100%', docsUrl: 'https://tripwireci.com/models/x/',
  };

  it('formats escaped workflow annotations', () => {
    expect(annotation(f)).toBe(
      '::warning file=src/a%2Cb.py,line=3,col=9,title=TW002 Model shutdown approaching::line1%0Aline2 100%25 https://tripwireci.com/models/x/',
    );
    expect(escapeData('a\r\nb')).toBe('a%0D%0Ab');
  });

  it('renders a table and a step summary', () => {
    expect(renderTable([])).toContain('no findings');
    expect(renderTable([f])).toContain('TW002');
    const md = renderSummary([f], { generatedAt: 'g', source: 's', filesScanned: 2, lockfilesScanned: 1, today: 't' });
    expect(md).toContain('| warning | TW002 |');
    expect(md).toContain('0 error(s), 1 warning(s)');
  });
});
