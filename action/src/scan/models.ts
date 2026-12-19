import type { DeprecationEntry, Provider } from '../types.ts';

export interface ModelMatch {
  entry: DeprecationEntry;
  line: number;
  col: number;
  text: string;
}

/** Maximal identifier-like runs. Model IDs never extend past these characters. */
const TOKEN_RE = /[A-Za-z0-9_][A-Za-z0-9_.:@/-]*/g;
const REGION_PREFIX = /^(us|eu|apac|global|us-gov)\./;
const QUOTES = new Set(['"', "'", '`']);

const PROVIDER_HINTS: Record<Provider, RegExp> = {
  openai: /openai/i,
  anthropic: /anthropic|cla\x75de/i,
  google: /gemini|vertex|google/i,
  aws_bedrock: /bedrock/i,
  azure_openai: /azure/i,
  mistral: /mistral/i,
  cohere: /cohere/i,
};

export interface ModelIndex {
  exact: Map<string, DeprecationEntry[]>;
}

export function buildModelIndex(entries: DeprecationEntry[]): ModelIndex {
  const exact = new Map<string, DeprecationEntry[]>();
  for (const e of entries) {
    const list = exact.get(e.model_id) ?? [];
    list.push(e);
    exact.set(e.model_id, list);
  }
  return { exact };
}

/** IDs without a digit (for example "command") are ordinary words and need extra context. */
export function isAmbiguousId(id: string): boolean {
  return !/\d/.test(id);
}

function candidates(token: string): string[] {
  const trimmed = token.replace(/[.:@/-]+$/, '');
  const primary = [token, trimmed];
  const noRegion = trimmed.replace(REGION_PREFIX, '');
  if (noRegion !== trimmed) primary.push(noRegion);
  const segments = trimmed.split(/[/]/).flatMap((s) => [s, ...s.split(':')]);
  return [...new Set([...primary, ...segments.filter(Boolean)])];
}

export function scanText(text: string, index: ModelIndex): ModelMatch[] {
  const out: ModelMatch[] = [];
  const lines = text.split(/\r?\n/);
  const hintCache = new Map<Provider, boolean>();
  const fileMentions = (p: Provider) => {
    if (!hintCache.has(p)) hintCache.set(p, PROVIDER_HINTS[p].test(text));
    return hintCache.get(p) as boolean;
  };

  lines.forEach((lineText, i) => {
    const seen = new Set<string>();
    for (const m of lineText.matchAll(TOKEN_RE)) {
      const token = m[0];
      const start = m.index ?? 0;
      for (const cand of candidates(token)) {
        const entries = index.exact.get(cand);
        if (!entries) continue;
        for (const entry of entries) {
          if (isAmbiguousId(cand)) {
            const before = lineText[start - 1];
            const after = lineText[start + token.length];
            const quoted = token === cand && QUOTES.has(before) && before === after;
            if (!quoted || !fileMentions(entry.provider)) continue;
          }
          const key = `${entry.provider}:${cand}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ entry, line: i + 1, col: start + Math.max(0, token.indexOf(cand)) + 1, text: cand });
        }
        // The longest matching candidate wins; do not also report its segments.
        break;
      }
    }
  });
  return out;
}
