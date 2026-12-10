/**
 * Argument parsers for the CLI, kept separate from cli.ts (which runs on
 * import) so they can be unit-tested.
 */
import { InvalidArgumentError } from 'commander';

/** Generating more than this per resource would take minutes and gigabytes. */
export const MAX_COUNT = 100_000;

/** Commander parser for a non-negative integer option, optionally capped. */
export function nonNegativeInt(label: string, max?: number) {
  return (value: string): number => {
    // Plain digits only: Number() would also accept "", " 1", "0x10" and "1e3".
    if (!/^\d+$/.test(value)) throw new InvalidArgumentError(`${label} must be a non-negative integer.`);
    const n = Number(value);
    if (!Number.isSafeInteger(n)) throw new InvalidArgumentError(`${label} is too large.`);
    if (max !== undefined && n > max) throw new InvalidArgumentError(`${label} must be at most ${max}.`);
    return n;
  };
}
