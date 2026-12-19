import { readdirSync, statSync, type Dirent } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'vendor', '.venv', 'venv', '__pycache__', 'target',
  '.next', '.nuxt', '.turbo', '.cache', 'coverage', '.terraform', '.tox', '.mypy_cache',
]);

export const SOURCE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.ipynb', '.go', '.rs', '.java',
  '.kt', '.kts', '.scala', '.rb', '.php', '.cs', '.swift', '.ex', '.exs', '.yaml', '.yml', '.json',
  '.toml', '.ini', '.cfg', '.conf', '.env', '.properties', '.tf', '.hcl', '.sh', '.md', '.mdx',
]);

export const SOURCE_FILENAMES = new Set(['.env.example', '.env.sample', '.env.template', 'Dockerfile']);

export const LOCKFILE_NAMES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'requirements.txt',
  'pyproject.toml', 'poetry.lock', 'Cargo.lock',
]);

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export interface WalkResult {
  sources: string[];
  lockfiles: string[];
}

function isSource(name: string): boolean {
  if (SOURCE_FILENAMES.has(name)) return true;
  if (/^requirements.*\.txt$/.test(name)) return false;
  const extensionStart = name.lastIndexOf('.');
  return extensionStart >= 0 && SOURCE_EXTENSIONS.has(name.slice(extensionStart).toLowerCase());
}

function isLockfile(name: string): boolean {
  return LOCKFILE_NAMES.has(name) || /^requirements[\w.-]*\.txt$/.test(name);
}

/** Walk a directory tree returning repo-relative POSIX paths. Symlinks are not followed. */
export function walk(root: string): WalkResult {
  const out: WalkResult = { sources: [], lockfiles: [] };
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop() as string;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) stack.push(full);
        continue;
      }
      if (!ent.isFile()) continue;
      const rel = relative(root, full).split(sep).join('/');
      const lock = isLockfile(ent.name);
      const src = isSource(ent.name) && !/(^|\/)(package-lock|npm-shrinkwrap)\.json$/.test(rel);
      if (!lock && !src) continue;
      try {
        if (statSync(full).size > MAX_FILE_BYTES && !lock) continue;
      } catch {
        continue;
      }
      if (lock) out.lockfiles.push(rel);
      if (src) out.sources.push(rel);
    }
  }
  out.sources.sort();
  out.lockfiles.sort();
  return out;
}
