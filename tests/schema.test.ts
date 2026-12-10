import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Faker, en } from '@faker-js/faker';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { generateItems } from '../src/data';
import { fakerForField, generateObject } from '../src/generate';
import { loadSchemaFile, pluralize, resourceNameFromExport, resourcesFromModule } from '../src/schema';

const fixture = path.join(__dirname, 'fixtures', 'schema.ts');
const seeded = () => {
  const f = new Faker({ locale: [en] });
  f.seed(42);
  return f;
};

describe('resource naming', () => {
  it.each([
    ['UserSchema', 'users'],
    ['Product', 'products'],
    ['BlogPost', 'blog-posts'],
    ['CategorySchema', 'categories'],
    ['addressSchema', 'addresses'],
    ['Box', 'boxes'],
    ['APIKeySchema', 'api-keys'],
    ['order_item', 'order-items'],
    ['Person', 'people'],
    ['ChildSchema', 'children'],
    ['StatusSchema', 'statuses'],
    ['OrderStatus', 'order-statuses'],
    ['Bus', 'buses'],
    ['MediaSchema', 'media'],
    ['SalesPerson', 'sales-people'],
    ['Species', 'species'],
    ['Datum', 'data'],
  ])('%s -> /%s', (exportName, expected) => {
    expect(resourceNameFromExport(exportName)).toBe(expected);
  });

  it('keeps already-plural words', () => {
    expect(pluralize('news')).toBe('news');
  });
});

describe('schema file parsing', () => {
  it('loads a TypeScript schema file and finds only object schemas', async () => {
    const resources = await loadSchemaFile(fixture);
    // ES module namespaces enumerate exports alphabetically.
    expect(resources.map((r) => [r.exportName, r.name])).toEqual([
      ['CategorySchema', 'categories'],
      ['Product', 'products'],
      ['UserSchema', 'users'],
    ]);
  });

  it('detects id types', async () => {
    const [categories, products, users] = await loadSchemaFile(fixture);
    expect(users).toMatchObject({ idKind: 'string', idInSchema: true });
    expect(products).toMatchObject({ idKind: 'number', idInSchema: true });
    expect(categories).toMatchObject({ idKind: 'string', idInSchema: false });
  });

  it('throws a helpful error for missing files', async () => {
    await expect(loadSchemaFile('./does-not-exist.ts')).rejects.toThrow(/Schema file not found/);
  });

  it('rejects modules with no object schemas', () => {
    expect(resourcesFromModule({ a: z.string(), b: 1 })).toEqual([]);
  });

  it('reports schema syntax errors readably (#28)', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mockhttpkit-syntax-')), 'broken.ts');
    writeFileSync(file, "import { z } from 'zod';\nexport const A = z.object({ id: z.number(), name: z.string() \n");
    const error = await loadSchemaFile(file).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toMatch(/^Could not load schema file .*broken\.ts: .*Unexpected token/);
    expect(message).not.toMatch(/[A-Za-z]:\\:/);
    expect(message).toMatch(/broken\.ts:3:0/);
    expect(message).not.toContain('\n');
  });

  it('turns wrapped object exports into resources and ignores other schemas (#9)', () => {
    const base = z.object({ id: z.number().int(), n: z.number() });
    const resources = resourcesFromModule({
      Refined: base.refine(() => true),
      Super: base.superRefine(() => {}),
      Transformed: base.transform((o) => o),
      Piped: base.pipe(base),
      Branded: base.brand<'X'>(),
      Words: z.string().transform((s) => s.split(' ')),
    });
    expect(resources.map((r) => r.name)).toEqual(['refineds', 'supers', 'transformeds', 'pipeds', 'brandeds']);
    for (const r of resources) {
      expect(r.idKind).toBe('number');
      expect(Object.keys(r.objectSchema.shape)).toEqual(['id', 'n']);
    }
  });

  it('rejects two exports mapping to the same route', () => {
    expect(() => resourcesFromModule({ User: z.object({}), UserSchema: z.object({}) })).toThrow(/same resource/);
  });
});

describe('fake data generation', () => {
  it('generates items that pass their own schema', async () => {
    const resources = await loadSchemaFile(fixture);
    for (const resource of resources) {
      const items = generateItems(resource, 25, seeded());
      expect(items).toHaveLength(25);
      for (const item of items) {
        const result = resource.schema.safeParse(item);
        expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
      }
    }
  });

  it('uses sequential ids for numeric schemas and UUIDs otherwise', async () => {
    const [categories, products, users] = await loadSchemaFile(fixture);
    expect(generateItems(products, 3, seeded()).map((i) => i.id)).toEqual([1, 2, 3]);
    expect(generateItems(users, 1, seeded())[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(generateItems(categories, 1, seeded())[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('infers faker methods from field names', () => {
    const item = generateObject(
      z.object({ email: z.string(), name: z.string(), website: z.string(), phone: z.string(), createdAt: z.string() }),
      { faker: seeded() },
    );
    expect(item.email).toMatch(/^[^@\s]+@[^@\s]+\.[a-z]+$/);
    expect(String(item.name).split(' ').length).toBeGreaterThanOrEqual(2);
    expect(item.website).toMatch(/^https?:\/\//);
    expect(Number.isNaN(Date.parse(String(item.createdAt)))).toBe(false);
  });

  it('only applies name heuristics that fit the field type', () => {
    expect(fakerForField('email', 'string')).toBeDefined();
    expect(fakerForField('email', 'number')).toBeUndefined();
    expect(fakerForField('reason', 'string')).toBeUndefined(); // must not look like a timestamp
    expect(fakerForField('userId', 'string')).toBeDefined();
    expect(fakerForField('paid', 'string')).toBeUndefined(); // must not look like an id
  });

  it('respects enums, literals, min/max and nested objects', () => {
    const schema = z.object({
      status: z.enum(['open', 'closed']),
      kind: z.literal('ticket'),
      priority: z.number().int().min(1).max(3),
      code: z.string().length(4),
      meta: z.object({ city: z.string() }),
      score: z.number().positive(),
    });
    const f = seeded();
    for (let i = 0; i < 50; i++) expect(schema.safeParse(generateObject(schema, { faker: f })).success).toBe(true);
  });
});
