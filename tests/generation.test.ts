import { Faker, en } from '@faker-js/faker';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { generateItems } from '../src/data';
import { generateObject, generateValue } from '../src/generate';
import { resourcesFromModule } from '../src/schema';

const seeded = (seed = 7) => {
  const f = new Faker({ locale: [en] });
  f.seed(seed);
  return f;
};

/** Generates `n` values for a field and returns the ones its schema rejects. */
function failures(schema: z.ZodTypeAny, field = 'value', n = 100) {
  const faker = seeded();
  const bad: unknown[] = [];
  for (let i = 0; i < n; i++) {
    const v = generateValue(schema, field, { faker });
    if (!schema.safeParse(v).success) bad.push(v);
  }
  return bad;
}

afterEach(() => vi.restoreAllMocks());

describe('number bounds (#2, #12 multipleOf)', () => {
  it.each([
    ['negative()', z.number().negative()],
    ['int().negative()', z.number().int().negative()],
    ['max(-5)', z.number().max(-5)],
    ['int().min(-50).max(-10)', z.number().int().min(-50).max(-10)],
    ['min(1e12) only', z.number().int().min(1e12)],
    ['gt(0).lt(1)', z.number().gt(0).lt(1)],
    ['int().multipleOf(7)', z.number().int().multipleOf(7)],
    ['multipleOf(0.5)', z.number().multipleOf(0.5)],
    ['multipleOf(5).min(-20).max(-1)', z.number().multipleOf(5).min(-20).max(-1)],
  ])('%s never crashes and always validates', (_label, schema) => {
    expect(failures(schema)).toEqual([]);
  });
});

describe('array / set / map / record generation (#11, #12)', () => {
  it.each([
    ['nonempty', z.array(z.string()).nonempty()],
    ['min(5)', z.array(z.number()).min(5)],
    ['max(1)', z.array(z.number()).max(1)],
    ['max(0)', z.array(z.number()).max(0)],
    ['length(4)', z.array(z.number()).length(4)],
    ['set', z.set(z.string())],
    ['set min(4)', z.set(z.number().int()).min(4)],
    ['map', z.map(z.string(), z.number())],
    ['record', z.record(z.number())],
    ['record with enum keys', z.record(z.enum(['x', 'y']), z.number())],
    ['record with literal key', z.record(z.literal('only'), z.boolean())],
    ['record with uuid keys', z.record(z.string().uuid(), z.number())],
  ])('%s', (_label, schema) => {
    expect(failures(schema as z.ZodTypeAny)).toEqual([]);
  });

  it('produces real Set and Map instances', () => {
    expect(generateValue(z.set(z.string()), 'tags')).toBeInstanceOf(Set);
    expect(generateValue(z.map(z.string(), z.number()), 'm')).toBeInstanceOf(Map);
  });

  it('uses every enum value as a record key', () => {
    const value = generateValue(z.record(z.enum(['x', 'y']), z.number()), 'r') as Record<string, number>;
    expect(Object.keys(value).sort()).toEqual(['x', 'y']);
  });
});

describe('string and date checks (#12)', () => {
  it.each([
    ['startsWith', z.string().startsWith('SKU-')],
    ['endsWith', z.string().endsWith('.png')],
    ['includes', z.string().includes('@')],
    ['startsWith + max', z.string().startsWith('ab').endsWith('yz').max(8)],
    ['base64', z.string().base64()],
    ['cidr', z.string().cidr()],
    ['cidr v6', z.string().cidr({ version: 'v6' })],
    ['ip v6', z.string().ip({ version: 'v6' })],
    ['email max(10)', z.string().email().max(10)],
    ['email min(40)', z.string().email().min(40)],
    ['url max(12)', z.string().url().max(12)],
    ['date min', z.date().min(new Date('2030-01-01'))],
    ['date max', z.date().max(new Date('2001-01-01'))],
    ['date range', z.date().min(new Date('2020-01-01')).max(new Date('2020-01-02'))],
    ['string -> coerce.number pipe', z.string().pipe(z.coerce.number())],
    ['bigint', z.bigint()],
    ['bigint negative', z.bigint().negative()],
  ])('%s', (_label, schema) => {
    expect(failures(schema as z.ZodTypeAny)).toEqual([]);
  });

  it('shortens emails instead of truncating them', () => {
    const v = generateValue(z.string().email().max(10), 'contact', { faker: seeded() }) as string;
    expect(v).toMatch(/^[a-z]\d@x\.io$/);
  });
});

describe('recursion (P4)', () => {
  it('generates valid recursive trees with optional children', () => {
    type Node = { name: string; children?: Node[] };
    const NodeSchema: z.ZodType<Node> = z.lazy(() => z.object({ name: z.string(), children: z.array(NodeSchema).optional() }));
    const Tree = z.object({ id: z.number().int(), root: NodeSchema });
    const faker = seeded();
    for (let i = 0; i < 20; i++) {
      const result = Tree.safeParse(generateObject(Tree, { faker }));
      expect(result.success).toBe(true);
    }
  });
});

describe('resource generation', () => {
  it('generates unique ids that satisfy constrained id schemas (#10)', () => {
    const [cuids, enums, uuids] = resourcesFromModule({
      Cuid: z.object({ id: z.string().cuid(), name: z.string() }),
      Enum: z.object({ id: z.enum(['a', 'b', 'c']), name: z.string() }),
      Uuid: z.object({ id: z.string().uuid(), name: z.string() }),
    });
    expect(cuids.idGenerator).toBe('schema');
    for (const [resource, count] of [
      [cuids, 10],
      [enums, 3],
      [uuids, 10],
    ] as const) {
      const items = generateItems(resource, count, seeded());
      expect(new Set(items.map((i) => i.id)).size).toBe(count);
      for (const item of items) expect(resource.schema.safeParse(item).success).toBe(true);
    }
  });

  it('fails with a clear message when an id schema runs out of values (#10)', () => {
    const [resource] = resourcesFromModule({ Enum: z.object({ id: z.enum(['a', 'b']) }) });
    expect(() => generateItems(resource, 3, seeded())).toThrow(/Could not generate a new unique id for \/enums/);
  });

  it('keeps plain string ids as UUIDs and numeric ids sequential (#10)', () => {
    const [plain, numeric] = resourcesFromModule({
      Plain: z.object({ id: z.string() }),
      Numeric: z.object({ id: z.number().int().positive() }),
    });
    expect(plain.idGenerator).toBe('uuid');
    expect(generateItems(numeric, 3, seeded()).map((i) => i.id)).toEqual([1, 2, 3]);
  });

  it('stores the validated input when a transform changes the type (#7)', () => {
    const [resource] = resourcesFromModule({
      Word: z.object({ id: z.number().int(), word: z.string(), size: z.string().transform((s) => s.length) }),
    });
    for (const item of generateItems(resource, 5, seeded())) {
      expect(typeof item.size).toBe('string');
      expect(resource.schema.safeParse(item).success).toBe(true);
    }
  });

  it('generates objects wrapped in refine / transform exports (#9)', () => {
    const [resource] = resourcesFromModule({
      Range: z.object({ id: z.number().int(), lo: z.number().int(), hi: z.number().int() }).refine((r) => r.lo < r.hi),
    });
    for (const item of generateItems(resource, 10, seeded())) expect(resource.schema.safeParse(item).success).toBe(true);
  });

  it('regenerates failing items and warns once per unsatisfiable field (#12 safety net)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [resource] = resourcesFromModule({
      Impossible: z.object({ id: z.number().int(), code: z.string().refine(() => false, 'never valid'), ok: z.string() }),
    });
    const items = generateItems(resource, 4, seeded());
    expect(items).toHaveLength(4);
    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/impossibles field "code"/);
  });

  it('generates the QA "broad" schema without invalid records', () => {
    const Node: z.ZodType<unknown> = z.lazy(() => z.object({ name: z.string(), children: z.array(Node) }));
    const [resource] = resourcesFromModule({
      Broad: z.object({
        id: z.number().int(),
        c: z.string().cuid(),
        neg: z.number().negative(),
        arrLen: z.array(z.number()).length(4),
        tuple: z.tuple([z.string(), z.number(), z.boolean()]),
        du: z.discriminatedUnion('type', [
          z.object({ type: z.literal('a'), a: z.string() }),
          z.object({ type: z.literal('b'), b: z.number() }),
        ]),
        tree: Node,
        big: z.bigint(),
        set: z.set(z.string()),
        map: z.map(z.string(), z.number()),
        intersection: z.object({ a: z.string() }).and(z.object({ b: z.number() })),
        pipe: z.string().pipe(z.coerce.number()),
        strictNested: z.object({ a: z.string() }).strict(),
      }),
    });
    const items = generateItems(resource, 30, seeded());
    expect(items.filter((i) => !resource.schema.safeParse(i).success)).toEqual([]);
  });
});
