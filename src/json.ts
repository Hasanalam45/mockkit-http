/**
 * JSON serialisation for stored records. Zod types without a JSON form are
 * mapped to the shapes `reviveValue` (validate.ts) turns back into real values:
 * BigInt -> decimal string, Set -> array, Map -> object. Dates use their own toJSON.
 */
export function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Set) return [...value];
  if (value instanceof Map) return Object.fromEntries([...value].map(([k, v]) => [String(k), v]));
  return value;
}
