// Prisma writes one star export per query in introspection completion order. Compare these
// as a sorted list, preserving duplicates, module paths, all other text and query bodies.
export function comparableSnapshot(name: string, text: string) {
  const source = text.replaceAll('\r\n', '\n');
  if (name !== 'sql.ts') return source;
  const star = /^export \* from "\.\/sql\/[A-Za-z0-9_]+\.js";?$/gm;
  const exports = [...source.matchAll(star)].map(match => match[0]).sort();
  let index = 0;
  return source.replace(star, () => exports[index++]);
}
