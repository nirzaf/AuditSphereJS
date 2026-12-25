import { HttpException } from '@nestjs/common';

/**
 * A menu entry is a hint: it says that a page would open for this person, and the page decides again. Each module answers for its own
 * pages with the check that the page itself uses. A refusal means no entry; a fault stays a fault.
 */
export async function menuEntries(pages: readonly (readonly [entries: readonly string[], opens: () => Promise<unknown>])[]): Promise<string[]> {
  const found: string[] = [];
  // One after another: this runs for everybody every half minute and must not take the connections of real work.
  for (const [entries, opens] of pages) {
    try { if (await opens()) found.push(...entries); } catch (error) {
      const refused = error instanceof HttpException ? error.getStatus() < 500 : typeof (error as { code?: unknown } | null)?.code === 'string' && /\.(denied|blocked|unavailable)$/.test((error as { code: string }).code);
      if (!refused) throw error;
    }
  }
  return found;
}
