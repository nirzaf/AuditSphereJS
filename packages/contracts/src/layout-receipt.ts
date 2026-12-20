export const layoutInputLimit = 120_000;

const nullableLineFields = new Set([
  'childLineCodes', 'referencedLineCodes', 'operations', 'taxonomyNodeCode', 'denominatorLineCode',
]);

/** Keep every previously admissible receipt byte-identical for idempotent replay.
 * The layout parser restores absent optional line fields to null. Never elide
 * the command's version, predecessor, review flags or any non-null value. */
export function layoutSaveJson(input: { draft: { lines: readonly unknown[] } }): string {
  const command = { action: 'SAVE', input };
  const serialize = (compact: boolean) => JSON.stringify(command, (key, value: unknown) => {
    if (!nullableLineFields.has(key)) return value;
    if (value === null || (Array.isArray(value) && !value.length)) return compact ? undefined : null;
    return value;
  });
  const full = serialize(false);
  return full.length <= layoutInputLimit ? full : serialize(true);
}
