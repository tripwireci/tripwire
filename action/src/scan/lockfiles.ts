import type { Ecosystem, LicenceFlipEntry } from '../types.ts';
import { compareVersions } from '../semver.ts';

export interface Dependency {
  ecosystem: Ecosystem;
  name: string;
  version: string;
  file: string;
  line: number;
}

export function normaliseName(ecosystem: Ecosystem, name: string): string {
  const n = name.trim();
  if (ecosystem === 'pypi') return n.toLowerCase().replace(/[-_.]+/g, '-');
  if (ecosystem === 'crates') return n.toLowerCase().replace(/_/g, '-');
  return n;
}

function lineOf(text: string, needle: string, from = 0): number {
  const idx = text.indexOf(needle, from);
  return idx < 0 ? 1 : text.slice(0, idx).split('\n').length;
}

// ------------------------------------------------------------------ npm

export function parsePackageLock(text: string, file: string): Dependency[] {
  const doc = JSON.parse(text) as {
    packages?: Record<string, { version?: string; link?: boolean }>;
    dependencies?: Record<string, { version?: string; dependencies?: Record<string, unknown> }>;
  };
  const out: Dependency[] = [];
  if (doc.packages) {
    for (const [path, meta] of Object.entries(doc.packages)) {
      if (!path || !meta?.version || meta.link) continue;
      const idx = path.lastIndexOf('node_modules/');
      if (idx < 0) continue;
      const name = path.slice(idx + 'node_modules/'.length);
      out.push({ ecosystem: 'npm', name, version: meta.version, file, line: lineOf(text, `"${path}"`) });
    }
    return out;
  }
  const walkDeps = (deps: Record<string, any> | undefined) => {
    for (const [name, meta] of Object.entries(deps ?? {})) {
      if (meta?.version && !String(meta.version).includes(':')) {
        out.push({ ecosystem: 'npm', name, version: meta.version, file, line: lineOf(text, `"${name}"`) });
      }
      walkDeps(meta?.dependencies);
    }
  };
  walkDeps(doc.dependencies);
  return out;
}

function splitNameSpec(spec: string): string {
  const s = spec.trim().replace(/^["']|["']$/g, '');
  const at = s.indexOf('@', 1);
  return at > 0 ? s.slice(0, at) : s;
}

export function parseYarnLock(text: string, file: string): Dependency[] {
  const out: Dependency[] = [];
  const lines = text.split(/\r?\n/);
  let names: string[] = [];
  let headerLine = 0;
  lines.forEach((raw, i) => {
    if (!raw.trim() || raw.trimStart().startsWith('#')) return;
    if (!raw.startsWith(' ') && raw.trimEnd().endsWith(':')) {
      const header = raw.trimEnd().slice(0, -1);
      if (header === '__metadata') {
        names = [];
        return;
      }
      names = [...new Set(header.split(',').map(splitNameSpec).filter(Boolean))];
      headerLine = i + 1;
      return;
    }
    const m = /^\s{2}version:?\s+"?([^"\s]+)"?/.exec(raw);
    if (m && names.length) {
      for (const name of names) out.push({ ecosystem: 'npm', name, version: m[1], file, line: headerLine });
      names = [];
    }
  });
  return out;
}

export function parsePnpmLock(text: string, file: string): Dependency[] {
  const out: Dependency[] = [];
  const seen = new Set<string>();
  let inSection = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/^(packages|snapshots):\s*$/.test(raw)) {
      inSection = true;
      return;
    }
    if (/^\S/.test(raw)) {
      inSection = false;
      return;
    }
    if (!inSection) return;
    const m = /^ {2}(['"]?)(\/?[^\s'"]+)\1:\s*$/.exec(raw);
    if (!m) return;
    let key = m[2].replace(/^\//, '').replace(/\(.*$/, '');
    let name: string;
    let version: string;
    const at = key.lastIndexOf('@');
    if (at > 0) {
      name = key.slice(0, at);
      version = key.slice(at + 1);
    } else {
      // pnpm v5 style: name/version
      const slash = key.lastIndexOf('/');
      if (slash <= 0) return;
      name = key.slice(0, slash);
      version = key.slice(slash + 1);
    }
    key = `${name}@${version}`;
    if (!/^\d/.test(version) || seen.has(key)) return;
    seen.add(key);
    out.push({ ecosystem: 'npm', name, version, file, line: i + 1 });
  });
  return out;
}

// ------------------------------------------------------------------ Python

const REQ_RE = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*===?\s*([A-Za-z0-9.!+_-]+)/;

export function parseRequirements(text: string, file: string): Dependency[] {
  const out: Dependency[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.split(' #')[0].split(';')[0].trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) return;
    const m = REQ_RE.exec(line);
    if (m) out.push({ ecosystem: 'pypi', name: m[1], version: m[2], file, line: i + 1 });
  });
  return out;
}

export function parsePyproject(text: string, file: string): Dependency[] {
  const out: Dependency[] = [];
  const lines = text.split(/\r?\n/);
  let section = '';
  let inDepsArray = false;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const sec = /^\[([^\]]+)\]\s*$/.exec(line);
    if (sec) {
      section = sec[1];
      inDepsArray = false;
      return;
    }
    if (section === 'project' && /^(dependencies)\s*=\s*\[/.test(line)) inDepsArray = true;
    if (section === 'project.optional-dependencies' && /=\s*\[/.test(line)) inDepsArray = true;
    if (inDepsArray || section === 'dependency-groups') {
      for (const m of line.matchAll(/["']([^"']+)["']/g)) {
        const dep = REQ_RE.exec(m[1]);
        if (dep) out.push({ ecosystem: 'pypi', name: dep[1], version: dep[2], file, line: i + 1 });
      }
      if (line.includes(']')) inDepsArray = false;
      return;
    }
    if (/^tool\.poetry\.(dev-)?dependencies$|^tool\.poetry\.group\.[^.]+\.dependencies$/.test(section)) {
      const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/.exec(line);
      if (!m || m[1].toLowerCase() === 'python') return;
      const spec = (m[2] ?? m[3] ?? '').trim().replace(/^==\s*/, '');
      if (/^\d[\w.!+-]*$/.test(spec)) out.push({ ecosystem: 'pypi', name: m[1], version: spec, file, line: i + 1 });
    }
  });
  return out;
}

/** poetry.lock and Cargo.lock share the [[package]] name/version layout. */
export function parsePackageTables(text: string, file: string, ecosystem: Ecosystem): Dependency[] {
  const out: Dependency[] = [];
  let name: string | null = null;
  let nameLine = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '[[package]]') {
      name = null;
      return;
    }
    const n = /^name\s*=\s*"([^"]+)"/.exec(line);
    if (n) {
      name = n[1];
      nameLine = i + 1;
      return;
    }
    const v = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (v && name) {
      out.push({ ecosystem, name, version: v[1], file, line: nameLine });
      name = null;
    }
  });
  return out;
}

export function parseLockfile(file: string, text: string): Dependency[] {
  const base = file.split('/').pop() ?? file;
  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') return parsePackageLock(text, file);
  if (base === 'yarn.lock') return parseYarnLock(text, file);
  if (base === 'pnpm-lock.yaml') return parsePnpmLock(text, file);
  if (base === 'pyproject.toml') return parsePyproject(text, file);
  if (base === 'poetry.lock') return parsePackageTables(text, file, 'pypi');
  if (base === 'Cargo.lock') return parsePackageTables(text, file, 'crates');
  if (/^requirements[\w.-]*\.txt$/.test(base)) return parseRequirements(text, file);
  return [];
}

// ------------------------------------------------------------------ matching

export interface LicenceMatch {
  dep: Dependency;
  flip: LicenceFlipEntry;
}

/**
 * For each dependency, the most recent licence change at or below the pinned
 * version is the one that governs it.
 */
export function matchLicenceFlips(deps: Dependency[], flips: LicenceFlipEntry[]): LicenceMatch[] {
  const byPkg = new Map<string, LicenceFlipEntry[]>();
  for (const f of flips) {
    const key = `${f.ecosystem}:${normaliseName(f.ecosystem, f.package)}`;
    const list = byPkg.get(key) ?? [];
    list.push(f);
    byPkg.set(key, list);
  }
  const out: LicenceMatch[] = [];
  const seen = new Set<string>();
  for (const dep of deps) {
    const key = `${dep.ecosystem}:${normaliseName(dep.ecosystem, dep.name)}`;
    const candidates = (byPkg.get(key) ?? []).filter((f) => compareVersions(dep.version, f.to_version) >= 0);
    if (!candidates.length) continue;
    candidates.sort((a, b) => compareVersions(b.to_version, a.to_version));
    const flip = candidates[0];
    const dedupe = `${dep.file}:${key}:${dep.version}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({ dep, flip });
  }
  return out;
}
