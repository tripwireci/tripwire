import type { Finding, Level } from './types.ts';

export function escapeData(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

export function escapeProperty(s: string): string {
  return escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

export function annotation(f: Finding): string {
  const props: string[] = [];
  if (f.file) props.push(`file=${escapeProperty(f.file)}`);
  if (f.line) props.push(`line=${f.line}`);
  if (f.col) props.push(`col=${f.col}`);
  props.push(`title=${escapeProperty(`${f.rule} ${f.title}`)}`);
  return `::${f.level} ${props.join(',')}::${escapeData(`${f.message} ${f.docsUrl}`)}`;
}

const LEVEL_ORDER: Record<Level, number> = { error: 0, warning: 1, notice: 2 };

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
      (a.file ?? '').localeCompare(b.file ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.subject.localeCompare(b.subject),
  );
}

function pad(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}~` : s.padEnd(n);
}

export function renderTable(findings: Finding[]): string {
  if (!findings.length) return 'Tripwire: no findings.';
  const rows = sortFindings(findings).map((f) => [
    f.level.toUpperCase(),
    f.rule,
    f.file ? `${f.file}:${f.line ?? 1}` : '-',
    f.subject,
    f.message,
  ]);
  const head = ['LEVEL', 'RULE', 'LOCATION', 'SUBJECT', 'DETAIL'];
  const widths = [7, 6, 40, 34, 0].map((w, i) =>
    i === 4 ? 0 : Math.min(w, Math.max(head[i].length, ...rows.map((r) => r[i].length))),
  );
  const fmt = (r: string[]) => r.map((c, i) => (i === 4 ? c : pad(c, widths[i]))).join('  ');
  const sep = widths.map((w, i) => '-'.repeat(i === 4 ? 6 : w)).join('  ');
  return [fmt(head), sep, ...rows.map(fmt)].join('\n');
}

function mdEscape(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/</g, '&lt;');
}

export interface SummaryMeta {
  generatedAt: string;
  source: string;
  filesScanned: number;
  lockfilesScanned: number;
  today: string;
}

export function renderSummary(findings: Finding[], meta: SummaryMeta): string {
  const counts = countLevels(findings);
  const lines = [
    '## Tripwire report',
    '',
    `Scanned ${meta.filesScanned} source files and ${meta.lockfilesScanned} lockfiles on the runner. ` +
      `Feed signature verified (generated ${meta.generatedAt}).`,
    '',
    `**${counts.error} error(s), ${counts.warning} warning(s), ${counts.notice} notice(s)**`,
    '',
  ];
  if (findings.length) {
    lines.push('| Level | Rule | Location | Subject | Detail |', '| --- | --- | --- | --- | --- |');
    for (const f of sortFindings(findings)) {
      const loc = f.file ? `\`${mdEscape(f.file)}:${f.line ?? 1}\`` : '-';
      lines.push(
        `| ${f.level} | ${f.rule} | ${loc} | \`${mdEscape(f.subject)}\` | ${mdEscape(f.message)} [docs](${f.docsUrl}) |`,
      );
    }
  } else {
    lines.push('No referenced models or pinned dependencies are affected.');
  }
  return `${lines.join('\n')}\n`;
}

export function countLevels(findings: Finding[]): Record<Level, number> {
  const c: Record<Level, number> = { error: 0, warning: 0, notice: 0 };
  for (const f of findings) c[f.level]++;
  return c;
}
