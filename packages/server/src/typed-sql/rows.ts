/**
 * TypedSQL reports every computed column (COALESCE, an aggregate, a cast) as nullable, because
 * PostgreSQL does not describe the nullability of expressions. A query whose SQL guarantees a
 * value reads it through this guard, so a broken guarantee fails loudly instead of leaking null.
 */
export function present<T>(value: T | null, column: string): T {
  if (value === null) throw new Error(`TypedSQL column ${column} was null`);
  return value;
}
