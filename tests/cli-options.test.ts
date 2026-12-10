import { InvalidArgumentError } from 'commander';
import { describe, expect, it } from 'vitest';
import { MAX_COUNT, nonNegativeInt } from '../src/cli-options';

describe('CLI integer options (#25, P3)', () => {
  const port = nonNegativeInt('--port', 65535);

  it('accepts plain digits', () => {
    expect(port('0')).toBe(0);
    expect(port('4000')).toBe(4000);
  });

  it.each(['', ' ', '0x10', '1e3', '-1', ' 1', '1.5', '65536'])('rejects %j', (value) => {
    expect(() => port(value)).toThrow(InvalidArgumentError);
  });

  it('caps --count with a clear error', () => {
    const count = nonNegativeInt('--count', MAX_COUNT);
    expect(count(String(MAX_COUNT))).toBe(100_000);
    expect(() => count('100001')).toThrow(/--count must be at most 100000/);
  });

  it('declares the binary name as mockhttpkit in package.json', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.name).toBe('mockhttpkit');
    expect(pkg.bin).toEqual({ mockhttpkit: 'dist/cli.js' });
  });
});
