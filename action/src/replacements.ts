import type { DeprecationEntry } from './types.ts';

export function resolveReplacements(entries: DeprecationEntry[], today: string): DeprecationEntry[] {
  const index = new Map(entries.map(e => [e.provider + ':' + e.model_id, e]));
  return entries.map(e => {
    const seen = new Set([e.model_id]);
    let id = e.replacement;
    for (let depth = 0; id && depth < 10; depth++) {
      if (seen.has(id)) break;
      seen.add(id);
      const next = index.get(e.provider + ':' + id);
      if (!next || next.shutdown_date > today) return { ...e, replacement: id };
      id = next.replacement;
    }
    return { ...e, replacement: null };
  });
}
