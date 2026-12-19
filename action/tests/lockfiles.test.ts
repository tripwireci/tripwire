import { describe, expect, it } from 'vitest';
import {
  matchLicenceFlips,
  normaliseName,
  parseLockfile,
  parsePackageLock,
  parsePackageTables,
  parsePnpmLock,
  parsePyproject,
  parseRequirements,
  parseYarnLock,
} from '../src/scan/lockfiles.ts';
import { compareVersions } from '../src/semver.ts';
import { fixtureBundle } from './helpers.ts';

const pairs = (deps: { name: string; version: string }[]) => deps.map((d) => `${d.name}@${d.version}`);

describe('lockfile parsers', () => {
  it('package-lock.json v3 including scoped and nested packages', () => {
    const text = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'app', version: '1.0.0' },
        'node_modules/@scope/pkg': { version: '2.0.0' },
        'node_modules/a/node_modules/b': { version: '0.1.0' },
        'node_modules/linked': { link: true, version: '9.9.9' },
      },
    }, null, 2);
    expect(pairs(parsePackageLock(text, 'package-lock.json'))).toEqual(['@scope/pkg@2.0.0', 'b@0.1.0']);
  });

  it('package-lock.json v1', () => {
    const text = JSON.stringify({
      lockfileVersion: 1,
      dependencies: { a: { version: '1.0.0', dependencies: { b: { version: '2.0.0' } } } },
    });
    expect(pairs(parsePackageLock(text, 'package-lock.json'))).toEqual(['a@1.0.0', 'b@2.0.0']);
  });

  it('yarn.lock classic and berry', () => {
    const classic = `# yarn lockfile v1

"@babel/core@^7.0.0", "@babel/core@^7.1.0":
  version "7.24.0"
  resolved "https://registry.yarnpkg.com/@babel/core/-/core-7.24.0.tgz"

tw-canary-gridkit@^3.0.0:
  version "3.1.0"
`;
    expect(pairs(parseYarnLock(classic, 'yarn.lock'))).toEqual(['@babel/core@7.24.0', 'tw-canary-gridkit@3.1.0']);
    const berry = `__metadata:
  version: 8

"lodash@npm:^4.17.21":
  version: 4.17.21
  resolution: "lodash@npm:4.17.21"
`;
    expect(pairs(parseYarnLock(berry, 'yarn.lock'))).toEqual(['lodash@4.17.21']);
  });

  it('pnpm-lock.yaml v5, v6 and v9', () => {
    const v9 = `lockfileVersion: '9.0'

importers:
  .:
    dependencies:
      react:
        specifier: ^18.0.0
        version: 18.3.1

packages:
  '@scope/pkg@2.0.0':
    resolution: {integrity: sha512-x}
  react@18.3.1:
    resolution: {integrity: sha512-y}

snapshots:
  react@18.3.1:
    dependencies:
      loose-envify: 1.4.0
  '@scope/pkg@2.0.0(react@18.3.1)': {}
`;
    expect(pairs(parsePnpmLock(v9, 'pnpm-lock.yaml'))).toEqual(['@scope/pkg@2.0.0', 'react@18.3.1']);
    const v6 = `packages:\n  /tw-canary-gridkit@3.0.0:\n    resolution: {}\n`;
    expect(pairs(parsePnpmLock(v6, 'pnpm-lock.yaml'))).toEqual(['tw-canary-gridkit@3.0.0']);
    const v5 = `packages:\n  /@scope/old/1.2.3:\n    resolution: {}\n`;
    expect(pairs(parsePnpmLock(v5, 'pnpm-lock.yaml'))).toEqual(['@scope/old@1.2.3']);
  });

  it('requirements.txt pins only', () => {
    const text = `# comment
requests==2.32.3
Django[argon2]==5.0.1 ; python_version >= "3.10"
flask>=3.0
-r other.txt
tw_canary.queue===2.0.1  # exact
`;
    const deps = parseRequirements(text, 'requirements.txt');
    expect(pairs(deps)).toEqual(['requests@2.32.3', 'Django@5.0.1', 'tw_canary.queue@2.0.1']);
    expect(deps[1].line).toBe(3);
  });

  it('pyproject.toml PEP 621 and Poetry', () => {
    const text = `[project]
name = "x"
requires-python = ">=3.11"
dependencies = [
  "httpx==0.27.0",
  "pydantic>=2",
]

[project.optional-dependencies]
dev = ["pytest==8.3.0"]

[tool.poetry.dependencies]
python = "^3.11"
tw-canary-queue = "2.0.0"
requests = "^2.31"
redis = { version = "5.0.1", extras = ["hiredis"] }
`;
    expect(pairs(parsePyproject(text, 'pyproject.toml'))).toEqual([
      'httpx@0.27.0', 'pytest@8.3.0', 'tw-canary-queue@2.0.0', 'redis@5.0.1',
    ]);
  });

  it('poetry.lock and Cargo.lock', () => {
    const lock = `[[package]]
name = "tw-canary-queue"
version = "2.0.1"
description = "x"

[package.dependencies]
redis = ">=4"

[[package]]
name = "redis"
version = "5.0.1"
`;
    expect(pairs(parsePackageTables(lock, 'poetry.lock', 'pypi'))).toEqual(['tw-canary-queue@2.0.1', 'redis@5.0.1']);
    expect(parseLockfile('sub/Cargo.lock', lock)[0].ecosystem).toBe('crates');
    expect(parseLockfile('requirements-dev.txt', 'a==1.0')[0].ecosystem).toBe('pypi');
  });
});

describe('versions and licence matching', () => {
  it('compares versions', () => {
    expect(compareVersions('3.0.0', '3.0.0')).toBe(0);
    expect(compareVersions('3.0.1', '3.0.0')).toBe(1);
    expect(compareVersions('2.10.0', '2.9.9')).toBe(1);
    expect(compareVersions('3.0.0-beta.1', '3.0.0')).toBe(-1);
    expect(compareVersions('2.0.0rc1', '2.0.0')).toBe(-1);
    expect(compareVersions('v1.2', '1.2.0')).toBe(0);
  });

  it('normalises package names per ecosystem', () => {
    expect(normaliseName('pypi', 'TW_Canary.Queue')).toBe('tw-canary-queue');
    expect(normaliseName('crates', 'TW_canary_vector')).toBe('tw-canary-vector');
    expect(normaliseName('npm', '@Scope/Pkg')).toBe('@Scope/Pkg');
  });

  const flips = fixtureBundle().licence_flips;
  const dep = (ecosystem: 'npm' | 'pypi' | 'crates', name: string, version: string) => ({
    ecosystem, name, version, file: 'f', line: 1,
  });

  it('flags versions at or past to_version only', () => {
    const out = matchLicenceFlips(
      [
        dep('npm', 'tw-canary-gridkit', '3.0.0'),
        dep('npm', 'tw-canary-auth', '1.0.0'),
        dep('pypi', 'TW_Canary_Queue', '2.0.1'),
        dep('crates', 'tw-canary-vector', '0.8.3'),
        dep('npm', 'lodash', '4.17.21'),
      ],
      flips,
    );
    expect(out.map((m) => m.dep.name)).toEqual(['tw-canary-gridkit', 'TW_Canary_Queue']);
    expect(out[0].flip.to_licence).toBe('BUSL-1.1');
  });

  it('uses the most recent applicable flip', () => {
    const extra = [
      ...flips,
      { ...flips[0], from_version: '3.9.0', to_version: '4.0.0', from_licence: 'BUSL-1.1', to_licence: 'MIT', severity: 'info' as const },
    ];
    const [m] = matchLicenceFlips([dep('npm', 'tw-canary-gridkit', '4.1.0')], extra);
    expect(m.flip.to_licence).toBe('MIT');
  });
});
