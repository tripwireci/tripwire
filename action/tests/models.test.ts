import { describe, expect, it } from 'vitest';
import { buildModelIndex, isAmbiguousId, scanText } from '../src/scan/models.ts';
import type { DeprecationEntry } from '../src/types.ts';
import { fixtureBundle } from './helpers.ts';

const index = buildModelIndex(fixtureBundle().deprecations);
const ids = (text: string) => scanText(text, index).map((m) => m.text);

describe('model ID scanner', () => {
  it('matches exact IDs in quotes of every style', () => {
    expect(ids(`model = "gpt-4-32k"`)).toEqual(['gpt-4-32k']);
    expect(ids(`model: 'claude-2.1'`)).toEqual(['claude-2.1']);
    expect(ids('const m = `o1-preview`;')).toEqual(['o1-preview']);
  });

  it('matches unquoted IDs in YAML, env and TOML', () => {
    expect(ids('fallback_model: open-mixtral-8x22b')).toEqual(['open-mixtral-8x22b']);
    expect(ids('OPENAI_MODEL=gpt-4.5-preview')).toEqual(['gpt-4.5-preview']);
    expect(ids('model = "gemini-1.5-pro-002" # pinned')).toEqual(['gemini-1.5-pro-002']);
    expect(ids('model:gpt-4-32k')).toEqual(['gpt-4-32k']);
  });

  it('does not match longer look-alike identifiers', () => {
    expect(ids('"gpt-4-32k-0613"')).toEqual([]);
    expect(ids('my_gpt-4-32k_backup')).toEqual([]);
    expect(ids('text-davinci-003x')).toEqual([]);
    expect(ids('xtext-davinci-003')).toEqual([]);
    expect(ids('"claude-2.10"')).toEqual([]);
  });

  it('handles trailing punctuation and paths', () => {
    expect(ids('We still call text-davinci-003.')).toEqual(['text-davinci-003']);
    expect(ids('publishers/google/models/gemini-1.5-pro-002:predict')).toEqual(['gemini-1.5-pro-002']);
  });

  it('matches Bedrock IDs with colons and cross-region prefixes', () => {
    expect(ids('modelId: "anthropic.claude-v2:1"')).toEqual(['anthropic.claude-v2:1']);
    expect(ids('"us.anthropic.claude-v2:1"')).toEqual(['anthropic.claude-v2:1']);
  });

  it('reports line and column', () => {
    const [m] = scanText('a\nb\n  x = "gpt-4-32k"', index);
    expect(m.line).toBe(3);
    expect(m.col).toBe(8);
  });

  it('reports a repeated ID once per line', () => {
    expect(ids('"gpt-4-32k" or "gpt-4-32k"')).toEqual(['gpt-4-32k']);
  });

  it('requires quotes and provider context for ambiguous dictionary-word IDs', () => {
    expect(isAmbiguousId('command')).toBe(true);
    expect(isAmbiguousId('gpt-4-32k')).toBe(false);
    expect(ids('run this command now')).toEqual([]);
    expect(ids(`x = "command"`)).toEqual([]);
    expect(ids(`import cohere\nco.chat(model="command")`)).toEqual(['command']);
    expect(ids(`import cohere\nrun the command`)).toEqual([]);
  });

  it('keeps entries from different providers with the same ID apart', () => {
    const shared: DeprecationEntry[] = [
      { provider: 'openai', model_id: 'gpt-4o-2024-05-13', shutdown_date: '2026-01-01', source_url: 'https://a' },
      { provider: 'azure_openai', model_id: 'gpt-4o-2024-05-13', shutdown_date: '2026-03-01', source_url: 'https://b' },
    ];
    const out = scanText('"gpt-4o-2024-05-13"', buildModelIndex(shared));
    expect(out.map((m) => m.entry.provider).sort()).toEqual(['azure_openai', 'openai']);
  });
});
