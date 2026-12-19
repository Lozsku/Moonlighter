const UNIT_MINUTES: Record<string, number> = { d: 8 * 60, h: 60, min: 1 };

/** Parses Sonar effort strings such as "1d2h30min" into minutes; undefined/empty/invalid → null. */
export function parseEffort(effort: string | undefined): number | null {
  if (!effort) return null;
  const text = effort.trim();
  if (!/^(\d+(d|h|min))+$/.test(text)) return null;
  let total = 0;
  for (const [, amount, unit] of text.matchAll(/(\d+)(d|h|min)/g)) {
    total += Number(amount) * (UNIT_MINUTES[unit as string] as number);
  }
  return total;
}

/** "<projectKey>:<path>" → "<path>" (everything after the first colon). */
export function filePath(component: string): string {
  const idx = component.indexOf(":");
  return idx === -1 ? component : component.slice(idx + 1);
}
