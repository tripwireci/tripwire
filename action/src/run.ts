import { resolveReplacements } from "./replacements.ts";
import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadVerifiedBundle } from './bundle.ts';
import { annotation, countLevels, renderSummary, renderTable } from './report.ts';
import { matchLicenceFlips, parseLockfile, type Dependency } from './scan/lockfiles.ts';
import { buildModelIndex, scanText } from './scan/models.ts';
import { classifyDeprecation, classifyLicenceFlip, daysUntil, describeDays, parseWarnDays, RULES, todayUtc } from './severity.ts';
import type { Bundle, Finding, ScanConfig } from './types.ts';
import { SignatureError } from './verify.ts';
import { walk } from './walk.ts';

type Env = Record<string, string | undefined>;

export function input(env: Env, name: string, fallback = ''): string {
  const v = env[`INPUT_${name.replace(/ /g, '_').toUpperCase()}`];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
}

function bool(v: string): boolean {
  return ['true', '1', 'yes', 'on'].includes(v.toLowerCase());
}

export function configFromEnv(env: Env): ScanConfig {
  const workspace = env.GITHUB_WORKSPACE || process.cwd();
  return {
    licenceKey: input(env, 'licence-key'),
    bundleUrl: input(env, 'bundle-url', 'https://api.tripwireci.com/feed/bundle.json'),
    bundlePath: input(env, 'bundle-path'),
    publicKey: input(env, 'public-key'),
    apiUrl: input(env, 'api-url', 'https://api.tripwireci.com').replace(/\/+$/, ''),
    warnDays: parseWarnDays(input(env, 'warn-days', '90,30,7')),
    failOnShutdown: bool(input(env, 'fail-on-shutdown', 'true')),
    failOnLicenceFlip: bool(input(env, 'fail-on-licence-flip', 'true')),
    scanPath: resolve(workspace, input(env, 'scan-path', '.')),
    docsBaseUrl: input(env, 'docs-base-url', 'https://tripwireci.com').replace(/\/+$/, ''),
    today: env.TRIPWIRE_TODAY || todayUtc(),
  };
}

export function modelSlug(provider: string, modelId: string): string {
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${slug(provider)}-${slug(modelId)}`;
}

function ruleDocs(cfg: ScanConfig, rule: string): string {
  return `${cfg.docsBaseUrl}/docs/#${rule.toLowerCase()}`;
}

// ------------------------------------------------------------------ licence key

function repoIsPrivate(env: Env): boolean | null {
  if (!env.GITHUB_EVENT_PATH) return null;
  try {
    const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    return typeof ev?.repository?.private === 'boolean' ? ev.repository.private : null;
  } catch {
    return null;
  }
}

export async function checkLicence(
  cfg: ScanConfig,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ findings: Finding[]; status: string }> {
  if (cfg.bundlePath) return { findings: [], status: 'skipped (offline bundle)' };
  const isPrivate = repoIsPrivate(env);
  if (!isPrivate && !cfg.licenceKey) return { findings: [], status: 'free (public repository)' };
  const docsUrl = `${cfg.docsBaseUrl}/docs/#private-repositories`;
  if (!cfg.licenceKey) {
    return {
      status: 'missing',
      findings: [{
        rule: 'TW910', level: 'error', kind: 'licence-key', subject: 'licence-key', title: RULES.TW910, docsUrl,
        message: 'This repository is private. Add a Solo or Team licence key as the licence-key input.',
      }],
    };
  }
  try {
    const res = await fetchImpl(`${cfg.apiUrl}/verify?key=${encodeURIComponent(cfg.licenceKey)}`);
    const body = (await res.json()) as { valid?: boolean; plan?: string; status?: string };
    if (body.valid) return { findings: [], status: `valid (${body.plan ?? 'paid'})` };
    return {
      status: 'invalid',
      findings: [{
        rule: 'TW911', level: isPrivate ? 'error' : 'warning', kind: 'licence-key', subject: 'licence-key',
        title: RULES.TW911, docsUrl,
        message: `Licence key was rejected (status: ${body.status ?? 'unknown'}).`,
      }],
    };
  } catch {
    // The licence API being unreachable never blocks a build.
    return { findings: [], status: 'unverified (API unreachable)' };
  }
}

// ------------------------------------------------------------------ scanning

export interface ScanResult {
  findings: Finding[];
  filesScanned: number;
  lockfilesScanned: number;
  dependencies: Dependency[];
}

export function scanRepository(root: string, bundle: Bundle, cfg: ScanConfig): ScanResult {
  const { sources, lockfiles } = walk(root);
  const index = buildModelIndex(resolveReplacements(bundle.deprecations, cfg.today));
  const findings: Finding[] = [];

  for (const file of sources) {
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const m of scanText(text, index)) {
      const e = m.entry;
      const v = classifyDeprecation(e, cfg.today, cfg.warnDays, cfg.failOnShutdown);
      const replacement = e.replacement ? ` Migrate to ${e.replacement}.` : " For alternatives, see provider migration guide.";
      const when =
        v.rule === 'TW001'
          ? `reached its shutdown date on ${e.shutdown_date} (${describeDays(v.days)})`
          : `shuts down on ${e.shutdown_date} (${describeDays(v.days)}${v.window ? `, inside the ${v.window}-day window` : ''})`;
      findings.push({
        rule: v.rule, level: v.level, kind: 'model', subject: m.text, file, line: m.line, col: m.col,
        title: RULES[v.rule],
        message: `${e.model_id} (${e.provider}) ${when}.${replacement}`,
        docsUrl: `${cfg.docsBaseUrl}/models/${modelSlug(e.provider, e.model_id)}/`,
      });
    }
  }

  const deps: Dependency[] = [];
  for (const file of lockfiles) {
    try {
      deps.push(...parseLockfile(file, readFileSync(join(root, file), 'utf8')));
    } catch {
      // Unparseable lockfiles are skipped rather than failing the build.
    }
  }
  for (const { dep, flip } of matchLicenceFlips(deps, bundle.licence_flips)) {
    const v = classifyLicenceFlip(flip, cfg.failOnLicenceFlip);
    findings.push({
      rule: v.rule, level: v.level, kind: 'licence', subject: `${dep.name}@${dep.version}`,
      file: dep.file, line: dep.line, title: RULES[v.rule],
      message:
        `${dep.name} ${dep.version} (${flip.ecosystem}) is at or past ${flip.to_version}, where the licence changed ` +
        `${flip.from_licence} -> ${flip.to_licence} (${flip.severity}). Last version under ${flip.from_licence}: ${flip.from_version}.` + (flip.notes?.includes("file needs review") ? " Licence file needs review." : ""),
      docsUrl: `${cfg.docsBaseUrl}/licences/${modelSlug(flip.ecosystem, flip.package)}/${encodeURIComponent(flip.to_version)}/`,
    });
  }
  return { findings, filesScanned: sources.length, lockfilesScanned: lockfiles.length, dependencies: deps };
}

// ------------------------------------------------------------------ entrypoint

export interface RunOptions {
  annotations: boolean;
  log: (line: string) => void;
  fetchImpl?: typeof fetch;
}

export interface RunOutcome {
  exitCode: number;
  findings: Finding[];
  summary: string;
}

export async function run(env: Env, opts: RunOptions): Promise<RunOutcome> {
  const cfg = configFromEnv(env);
  const log = opts.log;
  const findings: Finding[] = [];

  const licence = await checkLicence(cfg, env, opts.fetchImpl);
  findings.push(...licence.findings);

  let bundle: Bundle;
  let source: string;
  try {
    ({ bundle, source } = await loadVerifiedBundle({
      bundleUrl: cfg.bundleUrl,
      bundlePath: cfg.bundlePath,
      publicKey: cfg.publicKey,
      licenceKey: cfg.licenceKey,
      fetchImpl: opts.fetchImpl,
    }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const f: Finding = {
      rule: 'TW900', level: 'error', kind: 'bundle', subject: 'bundle', title: RULES.TW900, message,
      docsUrl: ruleDocs(cfg, 'TW900'),
    };
    if (!(err instanceof SignatureError)) f.title = 'Feed unavailable';
    if (opts.annotations) log(annotation(f));
    log(`Tripwire: ${message}`);
    return { exitCode: 1, findings: [...findings, f], summary: '' };
  }

  const age = -daysUntil(cfg.today, bundle.generated_at.slice(0, 10));
  if (age > 7) {
    findings.push({
      rule: 'TW901', level: 'warning', kind: 'bundle', subject: 'bundle', title: RULES.TW901,
      message: `Feed bundle was generated ${age} days ago (${bundle.generated_at}).`,
      docsUrl: ruleDocs(cfg, 'TW901'),
    });
  }

  const result = scanRepository(cfg.scanPath, bundle, cfg);
  findings.push(...result.findings);

  log(`Tripwire: feed verified (${source}, generated ${bundle.generated_at}); licence: ${licence.status}`);
  log(renderTable(findings));
  if (opts.annotations) for (const f of findings) if (f.level !== 'notice' || f.file) log(annotation(f));

  const summary = renderSummary(findings, {
    generatedAt: bundle.generated_at,
    source,
    filesScanned: result.filesScanned,
    lockfilesScanned: result.lockfilesScanned,
    today: cfg.today,
  });
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  const counts = countLevels(findings);
  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `errors=${counts.error}\nwarnings=${counts.warning}\nfindings=${findings.length}\n`,
    );
  }
  return { exitCode: counts.error > 0 ? 1 : 0, findings, summary };
}
