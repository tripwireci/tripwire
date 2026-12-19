// Bundles the Action and CLI into self-contained ESM files with zero runtime dependencies.
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const keyPath = fileURLToPath(new URL('../data/public-key.pem', import.meta.url));
const publicKey = existsSync(keyPath) ? readFileSync(keyPath, 'utf8').trim() : '';
if (!publicKey) console.warn('build: data/public-key.pem not found; the public-key input will be required.');

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  legalComments: 'none',
  define: { __TRIPWIRE_PUBLIC_KEY__: JSON.stringify(publicKey) },
};

await build({ ...common, entryPoints: ['src/index.ts'], outfile: 'dist/index.js' });
await build({
  ...common,
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.js',
  banner: { js: '#!/usr/bin/env node' },
});
console.log('build: wrote dist/index.js and dist/cli.js');
