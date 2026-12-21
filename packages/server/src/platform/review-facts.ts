import { createHash } from 'node:crypto';

export type ReviewPage<T> = (after: string | undefined, take: number) => Promise<T[] | null>;

// Read each source in ascending ID order within the caller's snapshot. Preserve
// existing inline facts and hash larger sets independently of page boundaries.
export async function collectReviewFacts<T extends { id: string }>(
  readers: ReviewPage<T>[],
  covered: (row: T) => boolean = () => true,
  outstanding: (row: T) => boolean = () => true,
) {
  const pageSize = 500;
  const inlineLimit = 10000;
  const inline: T[] = [];
  let hash: ReturnType<typeof createHash> | undefined;
  let count = 0;
  for (const readPage of readers) {
    let after: string | undefined;
    for (;;) {
      const rows = await readPage(after, pageSize);
      if (!rows) return null;
      for (const row of rows) {
        if (!covered(row)) return null;
        if (outstanding(row)) count++;
        if (!hash && inline.length === inlineLimit) {
          hash = createHash('sha256');
          for (const fact of inline) hash.update(JSON.stringify(fact)).update('\n');
          inline.length = 0;
        }
        if (hash) hash.update(JSON.stringify(row)).update('\n');
        else inline.push(row);
      }
      if (rows.length < pageSize) break;
      after = rows[rows.length - 1]!.id;
    }
  }
  return { count, facts: hash ? { count, sha256: hash.digest('hex') } : inline };
}
