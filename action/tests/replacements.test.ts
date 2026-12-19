import { expect, it } from 'vitest';
import { resolveReplacements } from '../src/replacements.ts';
import type { DeprecationEntry } from '../src/types.ts';

it('follows same-provider retirements through today and stops on cycles, gaps and depth limits', () => {
  const row = (model_id: string, replacement?: string): DeprecationEntry =>
    ({ model_id, replacement, provider: 'openai', shutdown_date: '2026-12-18', source_url: '' });
  const a = row('a', 'b');
  const resolve = (...rest: DeprecationEntry[]) => resolveReplacements([a, ...rest], '2026-12-18')[0].replacement;
  expect(resolve(row('b', 'c'), { ...row('c'), provider: 'google' })).toBe('c');
  expect(resolve({ ...row('b'), shutdown_date: '2026-12-19' })).toBe('b');
  expect(resolve(row('b', 'a'))).toBeNull();
  expect(resolve(row('b'))).toBeNull();
  expect(resolve(row('b', '0'), ...Array.from({length: 10}, (_, i) => row(String(i), String(i+1))))).toBeNull();
  expect(a.replacement).toBe('b');
});
