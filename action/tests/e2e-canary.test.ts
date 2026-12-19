import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLicence, configFromEnv, run } from '../src/run.ts';
import type { Finding } from '../src/types.ts';
import { REPO_ROOT, writeSignedBundle } from './helpers.ts';

function setup(extraEnv: Record<string, string> = {}) {
  const fx = writeSignedBundle();
  const work = mkdtempSync(join(tmpdir(), 'tripwire-run-'));
  const summary = join(work, 'summary.md');
  const output = join(work, 'output.txt');
  writeFileSync(summary, '');
  writeFileSync(output, '');
  const env: Record<string, string> = {
    GITHUB_WORKSPACE: REPO_ROOT,
    'INPUT_SCAN-PATH': 'canary',
    'INPUT_BUNDLE-PATH': fx.bundlePath,
    'INPUT_PUBLIC-KEY': fx.publicKeyPem,
    TRIPWIRE_TODAY: '2025-06-01',
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
    ...extraEnv,
  };
  const lines: string[] = [];
  return { fx, env, lines, summary, output, log: (l: string) => lines.push(l) };
}

const bySubject = (findings: Finding[]) =>
  Object.fromEntries(findings.map((f) => [f.subject, `${f.rule}:${f.level}:${f.file}`]));

describe('end-to-end canary scan', () => {
  it('finds every planted issue and nothing in safe files', async () => {
    const s = setup();
    const out = await run(s.env, { annotations: true, log: s.log });
    const got = bySubject(out.findings);

    expect(got).toEqual({
      'text-davinci-003': 'TW001:error:src/client.ts',
      'open-mixtral-8x22b': 'TW001:error:config/models.yaml',
      'gpt-35-turbo-0613': 'TW001:error:config/models.yaml',
      'gpt-4-32k': 'TW002:warning:src/summarise.py',
      'claude-3-sonnet-20240229': 'TW002:warning:src/summarise.py',
      'anthropic.claude-v2:1': 'TW002:warning:src/client.ts',
      'o1-preview': 'TW002:warning:src/client.ts',
      'gpt-4.5-preview': 'TW002:warning:.env.example',
      command: 'TW003:notice:src/summarise.py',
      'gemini-1.5-pro-002': 'TW003:notice:src/client.ts',
      'tw-canary-gridkit@3.1.0': 'TW101:error:package-lock.json',
      'tw-canary-charts@4.2.1': 'TW102:notice:package-lock.json',
      'tw-canary-queue@2.0.1': 'TW101:error:requirements.txt',
      'tw-canary-vector@0.9.2': 'TW101:error:Cargo.lock',
    });
    expect(out.findings.some((f) => f.file === 'src/safe.ts')).toBe(false);
    expect(out.exitCode).toBe(1);

    const gpt = out.findings.find((f) => f.subject === 'gpt-4-32k')!;
    expect(gpt.message).toContain('in 5 days, inside the 7-day window');
    expect(gpt.message).toContain('Migrate to gpt-4o');
    expect(gpt.docsUrl).toBe('https://tripwireci.com/models/openai-gpt-4-32k/');
    const grid = out.findings.find((f) => f.subject.startsWith('tw-canary-gridkit'))!;
    expect(grid.message).toContain('MIT -> BUSL-1.1');
    expect(grid.docsUrl).toContain("/licences/npm-tw-canary-gridkit/3.0.0/");

    const annotations = s.lines.filter((l) => l.startsWith('::'));
    expect(annotations.filter((l) => l.startsWith('::error')).length).toBe(6);
    expect(annotations.filter((l) => l.startsWith('::warning')).length).toBe(5);
    expect(annotations.some((l) => l.includes('file=src/summarise.py,line=9'))).toBe(true);

    expect(readFileSync(s.output, 'utf8')).toBe('errors=6\nwarnings=5\nfindings=14\n');
    const md = readFileSync(s.summary, 'utf8');
    expect(md).toContain('## Tripwire report');
    expect(md).toContain('6 error(s), 5 warning(s), 3 notice(s)');
  });

  it('passes when failures are downgraded by config', async () => {
    const s = setup({ 'INPUT_FAIL-ON-SHUTDOWN': 'false', 'INPUT_FAIL-ON-LICENCE-FLIP': 'false' });
    const out = await run(s.env, { annotations: false, log: s.log });
    expect(out.exitCode).toBe(0);
    expect(out.findings.filter((f) => f.level === 'error')).toEqual([]);
  });

  it('fails hard on a tampered bundle without scanning', async () => {
    const s = setup();
    const tampered = readFileSync(s.fx.bundlePath, 'utf8').replace('"2025-06-06"', '"2030-06-06"');
    writeFileSync(s.fx.bundlePath, tampered);
    const out = await run(s.env, { annotations: true, log: s.log });
    expect(out.exitCode).toBe(1);
    expect(out.findings.map((f) => f.rule)).toEqual(['TW900']);
    expect(s.lines[0]).toMatch(/^::error .*TW900/);
  });

  it('warns when the bundle is stale', async () => {
    const s = setup({ TRIPWIRE_TODAY: '2025-06-20' });
    const out = await run(s.env, { annotations: false, log: s.log });
    expect(out.findings.some((f) => f.rule === 'TW901')).toBe(true);
  });

  it('skips node_modules, dist and vendor directories', async () => {
    const s = setup();
    const repo = mkdtempSync(join(tmpdir(), 'tripwire-skip-'));
    for (const d of ['node_modules/x', 'dist', 'vendor', 'src']) mkdirSync(join(repo, d), { recursive: true });
    for (const d of ['node_modules/x', 'dist', 'vendor']) writeFileSync(join(repo, d, 'a.js'), 'const m = "gpt-4-32k";');
    writeFileSync(join(repo, 'src', 'ok.js'), 'const m = "gpt-4o";');
    const out = await run({ ...s.env, 'INPUT_SCAN-PATH': repo }, { annotations: false, log: s.log });
    expect(out.findings).toEqual([]);
    expect(out.exitCode).toBe(0);
  });

  it('scans a copy of the canary repository from a remote bundle URL', async () => {
    const s = setup();
    const copy = mkdtempSync(join(tmpdir(), 'tripwire-canary-'));
    cpSync(join(REPO_ROOT, 'canary'), copy, { recursive: true });
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith('/bundle.sig')) return new Response(s.fx.signature);
      if (u.endsWith('/bundle.json')) return new Response(new Uint8Array(s.fx.bytes));
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const env = { ...s.env, 'INPUT_BUNDLE-PATH': '', 'INPUT_SCAN-PATH': copy };
    const out = await run(env, { annotations: false, log: s.log, fetchImpl });
    expect(out.findings.length).toBe(14);
  });
});

describe('licence key check', () => {
  const event = (isPrivate: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), 'tripwire-event-'));
    const p = join(dir, 'event.json');
    writeFileSync(p, JSON.stringify({ repository: { private: isPrivate } }));
    return p;
  };
  const api = (body: object) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;

  it('is free for public repositories', async () => {
    const env = { GITHUB_EVENT_PATH: event(false) };
    const r = await checkLicence(configFromEnv(env), env, api({ valid: false }));
    expect(r.findings).toEqual([]);
    expect(r.status).toContain('public');
  });

  it('requires a key for private repositories', async () => {
    const env = { GITHUB_EVENT_PATH: event(true) };
    const r = await checkLicence(configFromEnv(env), env, api({}));
    expect(r.findings[0].rule).toBe('TW910');
  });

  it('accepts a valid key and rejects an invalid one', async () => {
    const env = { GITHUB_EVENT_PATH: event(true), 'INPUT_LICENCE-KEY': 'tw_live_x' };
    expect((await checkLicence(configFromEnv(env), env, api({ valid: true, plan: 'team' }))).status).toBe('valid (team)');
    const bad = await checkLicence(configFromEnv(env), env, api({ valid: false, status: 'revoked' }));
    expect(bad.findings[0].rule).toBe('TW911');
  });

  it('never blocks when the API is unreachable, and skips entirely offline', async () => {
    const env = { GITHUB_EVENT_PATH: event(true), 'INPUT_LICENCE-KEY': 'tw_live_x' };
    const down = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    expect((await checkLicence(configFromEnv(env), env, down)).findings).toEqual([]);
    const offline = { ...env, 'INPUT_BUNDLE-PATH': '/tmp/bundle.json' };
    expect((await checkLicence(configFromEnv(offline), offline, down)).status).toContain('offline');
  });
});
