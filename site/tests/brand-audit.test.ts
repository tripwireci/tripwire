import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSite } from '../src/build.ts';
import { loadConfig, REPO_ROOT } from '../src/config.ts';
import { makeDataDir } from './fixture.ts';

// Public surfaces that must stay free of operator identity and internal meta references.
const PUBLIC_PATHS = [
  'README.md',
  'docs',
  'action',
  'site/public',
  'site/src',
  'worker/src/email.ts',
  'pipeline/email_templates',
  'pipeline/prompts/support_answer.md',
  'package.json',
  'worker/package.json',
  'site/package.json',
  'canary',
  'config/tripwire.json',
];

const SKIP_DIRS = new Set(['node_modules', '.git', '.wrangler']);
const TEXT_EXT = /\.(md|ts|tsx|js|mjs|cjs|json|ya?ml|html|xml|txt|css|toml|py|lock|example|pem|hex|sig)$|(^|\/)(_headers|robots\.txt|Cargo\.lock)$/;

// Built with escapes so this file never contains the strings it hunts for.
const EM_DASH = String.fromCharCode(0x2014);

interface Rule {
  name: string;
  re: RegExp;
  ignore?: RegExp;
}

// Case-sensitive model IDs and numeric URL slugs. A bare name still matches.
const MODEL_PATTERN = /\b(?:openai-)?(?:gpt-\d+(?:[.-]\d+)*-c\x6fdex(?:-[a-z0-9.]+)*|c\x6fdex(?:-[a-z0-9][a-z0-9.]*)+)\b/g;

function matches(rule: Rule, line: string): boolean {
  return rule.re.test(rule.ignore ? line.replace(rule.ignore, ' ') : line);
}

const RULES: Rule[] = [
  { name: 'em dash', re: new RegExp(EM_DASH) },
  { name: 'operator name', re: new RegExp(`h${"arr"}ison|o['${String.fromCharCode(0x2019)}]?\\s?s${"he"}a`, 'i') },
  { name: 'AI-run', re: /\bAI[- ]?(run|powered|operated|driven|generated|written|assistant)\b/i },
  { name: 'autonomous', re: /\bautonomous(ly)?\b/i },
  { name: 'agent', re: /\bagents?\b/i },
  { name: 'bot', re: /\bbots?\b/i },
  { name: 'G\x72ok', re: /\bg\x72ok\b/i },
  { name: 'C\x6caude Code', re: /c\x6caude[ -]?code/i },
  { name: 'C\x6fdex', re: /\bc\x6fdex\b/i, ignore: MODEL_PATTERN },
  { name: 'M\x75se', re: /\bM\x75se\b/ },
  { name: 'D\x6ft', re: /\bD\x6ft\b/ },
  { name: 'C\x6caude brand as meta reference', re: /\bC\x6caude\b(?![-.\w])/ },
  { name: 'LLM-powered automation', re: /\b(LLM|language model)[- ](powered|driven|based automation|run)\b/i },
  { name: 'artificial intelligence', re: /artificial intelligence|large language model/i },
];

const ALLOWED_EMAIL_DOMAINS = /@(tripwireci\.com|tripwire\.example|customer\.example|example\.(com|dev|org))$/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

function collect(path: string, out: string[]): void {
  if (!existsSync(path)) return;
  const st = statSync(path);
  if (st.isDirectory()) {
    for (const name of readdirSync(path)) if (!SKIP_DIRS.has(name)) collect(join(path, name), out);
    return;
  }
  if (TEXT_EXT.test(path) && st.size < 5_000_000) out.push(path);
}

function audit(files: string[], root: string): string[] {
  const problems: string[] = [];
  for (const file of files) {
    // "User-agent" is a required robots.txt directive, not a meta reference.
    const text = readFileSync(file, 'utf8').replace(/User-agent/g, 'User-x');
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      for (const rule of RULES) {
        if (matches(rule, line)) problems.push(`${relative(root, file)}:${i + 1} [${rule.name}] ${line.trim().slice(0, 120)}`);
      }
      for (const m of line.matchAll(EMAIL_RE)) {
        if (!ALLOWED_EMAIL_DOMAINS.test(m[0])) problems.push(`${relative(root, file)}:${i + 1} [email] ${m[0]}`);
      }
    });
  }
  return problems;
}

describe('brand and privacy audit', () => {
  it('rules catch what they should (self-test)', () => {
    const bad = [
      'c\x6fdex exec', 'C\x6fdex CLI', 'OpenAI C\x6fdex', 'gpt-5-c\x6fdex and C\x6fdex',
      `Built by an ${'AI'}-run team`, `fully ${'autono'}mous`, `our support ${'b'}ot`, `${'Cla'}ude Code`,
      `${'Co'}dex`, `${'Gr'}ok Bot`, `a ${EM_DASH} b`, `${'Harr'}ison`, `${'Mu'}se`, `${'Do'}t`,
    ];
    for (const s of bad) expect(RULES.some((r) => matches(r, s)), s).toBe(true);
    const fine = [
      'gpt-5.1-c\x6fdex-max', 'c\x6fdex-mini-latest', '/models/openai-gpt-5-3-c\x6fdex/',
      'c\x6caude-3-opus-20240229', 'anthropic.c\x6caude-v2:1', 'robots.txt', 'D\x6ftenv files', 'LLM model shutdown dates', 'd\x6ft.notation'];
    for (const s of fine) expect(RULES.some((r) => matches(r, s)), s).toBe(false);
  });

  it('finds zero violations across public surfaces and a fresh site build', () => {
    const built = mkdtempSync(join(tmpdir(), 'tripwire-audit-'));
    buildSite({ dataDir: makeDataDir(), outDir: built, config: loadConfig({}) });
    const files: string[] = [];
    for (const p of PUBLIC_PATHS) collect(join(REPO_ROOT, p), files);
    collect(built, files);
    const real = mkdtempSync(join(tmpdir(), 'tripwire-audit-data-'));
    buildSite({ dataDir: join(REPO_ROOT, 'data'), outDir: real, config: loadConfig({}) });
    collect(real, files);
    expect(files).toContain(join(real, 'data', 'deprecations.json'));
    expect(files.length).toBeGreaterThan(40);
    expect(audit(files, REPO_ROOT)).toEqual([]);
  });

  it('package metadata uses the brand identity only', () => {
    for (const p of ['package.json', 'action/package.json', 'worker/package.json', 'site/package.json']) {
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, p), 'utf8'));
      expect(pkg.author, p).toBe('Tripwire Maintainers');
    }
    const py = readFileSync(join(REPO_ROOT, 'pyproject.toml'), 'utf8');
    expect(py).toContain('name = "Tripwire Maintainers"');
  });
});
