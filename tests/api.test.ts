import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Faker, en } from '@faker-js/faker';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type AppOptions, createApp } from '../src/app';
import { loadSeedFile, populateStore } from '../src/data';
import { resourcesFromModule } from '../src/schema';
import { MemoryStore } from '../src/store';

afterEach(() => vi.restoreAllMocks());

function appFor(mod: Record<string, unknown>, count = 3, options: AppOptions = {}) {
  const resources = resourcesFromModule(mod);
  const store = new MemoryStore();
  const faker = new Faker({ locale: [en] });
  faker.seed(3);
  populateStore(store, resources, { count, faker });
  return { app: createApp(resources, store, options), store, resources };
}

const Product = z.object({ id: z.number().int(), title: z.string(), createdAt: z.date() });
const Category = z.object({ label: z.string() });

describe('reviving JSON into Zod types (#3, #4, #12)', () => {
  const Event = z.object({
    id: z.number().int(),
    when: z.union([z.date(), z.null()]),
    shape: z.discriminatedUnion('type', [
      z.object({ type: z.literal('a'), at: z.date() }),
      z.object({ type: z.literal('b'), n: z.number() }),
    ]),
    byDay: z.record(z.date()),
    pair: z.tuple([z.string(), z.date()]),
    both: z.object({ x: z.date() }).and(z.object({ y: z.bigint() })),
    big: z.bigint(),
    tags: z.set(z.string()),
    scores: z.map(z.string(), z.number()),
    lazy: z.lazy(() => z.object({ at: z.date() })),
  });
  const body = {
    when: '2024-01-01T00:00:00.000Z',
    shape: { type: 'a', at: '2024-02-02T00:00:00.000Z' },
    byDay: { mon: '2024-03-04T00:00:00.000Z' },
    pair: ['p', '2024-05-05T00:00:00.000Z'],
    both: { x: '2024-06-06T00:00:00.000Z', y: '12345678901234567890' },
    big: 42,
    tags: ['a', 'b'],
    scores: { alice: 3 },
    lazy: { at: '2024-07-07T00:00:00.000Z' },
  };

  it('accepts JSON for unions, records, tuples, intersections, lazies, bigint, set and map', async () => {
    const { app, store } = appFor({ Event }, 0);
    const res = await request(app).post('/events').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ ...body, big: '42', id: 1 });
    const stored = store.get('events', 1)!;
    expect(stored.big).toBe(42n);
    expect(stored.tags).toBeInstanceOf(Set);
    expect(stored.scores).toBeInstanceOf(Map);
    expect(stored.when).toBeInstanceOf(Date);
  });

  it('serialises generated Set / Map / BigInt values as JSON', async () => {
    const { app } = appFor({ Event }, 2);
    const res = await request(app).get('/events');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body[0].tags)).toBe(true);
    expect(typeof res.body[0].scores).toBe('object');
    expect(res.body[0].big).toMatch(/^-?\d+$/);
  });
});

describe('write semantics', () => {
  it('stores a consistent shape for type-changing transforms and PATCH keeps working (#7)', async () => {
    const Word = z.object({ id: z.number().int(), word: z.string(), size: z.string().transform((s) => s.length) });
    const { app } = appFor({ Word }, 1);
    const created = await request(app).post('/words').send({ word: 'hi', size: 'abc' });
    expect(created.status).toBe(201);
    expect(created.body.size).toBe('abc');
    const patched = await request(app).patch(`/words/${created.body.id}`).send({ word: 'hello' });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(patched.body).toMatchObject({ word: 'hello', size: 'abc' });
  });

  it('stores the parsed output when it re-validates (defaults, trimming)', async () => {
    const Note = z.object({ id: z.number().int(), text: z.string().trim(), pinned: z.boolean().default(false) });
    const { app } = appFor({ Note }, 0);
    const res = await request(app).post('/notes').send({ text: '  x  ' });
    expect(res.body).toEqual({ id: 1, text: 'x', pinned: false });
  });

  it('accepts writes to a .strict() schema without an id field (#8)', async () => {
    const Tag = z.object({ label: z.string() }).strict();
    const { app } = appFor({ Tag }, 2);
    const res = await request(app).post('/tags').send({ label: 'x' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(typeof res.body.id).toBe('string');
    expect((await request(app).put(`/tags/${res.body.id}`).send({ label: 'y' })).status).toBe(200);
    expect((await request(app).post('/tags').send({ label: 'z', extra: 1 })).status).toBe(400);
  });

  it('validates wrapped object exports with the outer schema (#9)', async () => {
    const Range = z
      .object({ id: z.number().int(), lo: z.number(), hi: z.number() })
      .refine((r) => r.lo < r.hi, { message: 'lo must be below hi', path: ['lo'] });
    const Ignored = z.string().transform((s) => s.length);
    const { app, resources } = appFor({ Range, Ignored });
    expect(resources.map((r) => r.name)).toEqual(['ranges']);
    expect((await request(app).post('/ranges').send({ lo: 1, hi: 2 })).status).toBe(201);
    const bad = await request(app).post('/ranges').send({ lo: 3, hi: 2 });
    expect(bad.status).toBe(400);
    expect(bad.body.issues[0]).toMatchObject({ path: 'lo', message: 'lo must be below hi' });
  });

  it('validates a requested id before the 409 check (#19)', async () => {
    const { app } = appFor({ Product, Category }, 2);
    const idIssue = (res: request.Response) => res.body.issues?.[0]?.path;
    for (const id of [{}, '5', true, null]) {
      const res = await request(app).post('/products').send({ id, title: 't', createdAt: '2024-01-01' });
      expect(res.status, JSON.stringify(id)).toBe(400);
      expect(idIssue(res)).toBe('id');
    }
    for (const id of [{}, '', false]) {
      const res = await request(app).post('/categories').send({ id, label: 'x' });
      expect(res.status, JSON.stringify(id)).toBe(400);
      expect(idIssue(res)).toBe('id');
    }
    expect((await request(app).post('/categories').send({ id: 77, label: 'x' })).status).toBe(201);
    expect((await request(app).get('/categories/77')).status).toBe(200);
    expect((await request(app).post('/products').send({ id: 1, title: 't', createdAt: '2024-01-01' })).status).toBe(409);
  });

  it('rejects non-object bodies on POST, PUT and PATCH (#20)', async () => {
    const { app } = appFor({ Product }, 1);
    for (const [method, url] of [
      ['post', '/products'],
      ['put', '/products/1'],
      ['patch', '/products/1'],
    ] as const) {
      const res = await request(app)[method](url).send([{ title: 'x' }]);
      expect(res.status, `${method} ${url}`).toBe(400);
      expect(res.body.issues[0].message).toMatch(/JSON object/);
    }
  });

  it('never reuses the id of a deleted newest record (#21)', async () => {
    const { app } = appFor({ Product }, 3);
    expect((await request(app).delete('/products/3')).status).toBe(204);
    const res = await request(app).post('/products').send({ title: 't', createdAt: '2024-01-01' });
    expect(res.body.id).toBe(4);
  });
});

describe('reading', () => {
  it('parses only plain decimal ids (#16)', async () => {
    const { app } = appFor({ Product }, 3);
    expect((await request(app).get('/products/1')).status).toBe(200);
    for (const raw of ['0x1', '%201', '1e0', '+1']) expect((await request(app).get(`/products/${raw}`)).status, raw).toBe(404);
  });

  it('ignores malformed, empty or repeated _limit / _offset (#17)', async () => {
    const { app } = appFor({ Product }, 5);
    for (const q of ['_limit=abc', '_limit=', '_limit=1&_limit=2', '_offset=abc', '_offset=']) {
      expect((await request(app).get(`/products?${q}`)).body, q).toHaveLength(5);
    }
    expect((await request(app).get('/products?_limit=2&_offset=1')).body.map((p: { id: number }) => p.id)).toEqual([2, 3]);
  });

  it('matches Date fields by ISO string and ORs repeated filters (#13, #18)', async () => {
    const { app, store } = appFor({ Product }, 3);
    const [a, b] = store.list('products');
    const iso = (a.createdAt as Date).toISOString();
    const byDate = await request(app).get(`/products?createdAt=${encodeURIComponent(iso)}`);
    expect(byDate.body.map((p: { id: number }) => p.id)).toContain(a.id);
    const either = await request(app).get(`/products?id=${a.id}&id=${b.id}`);
    expect(either.body.map((p: { id: number }) => p.id)).toEqual([a.id, b.id]);
  });
});

describe('auth (#23, #24)', () => {
  it('accepts a configured token written as "Bearer <token>"', async () => {
    const { app } = appFor({ Product }, 1, { auth: { header: 'authorization', token: 'Bearer abc' } });
    expect((await request(app).get('/products').set('Authorization', 'Bearer abc')).status).toBe(200);
    expect((await request(app).get('/products').set('Authorization', 'abc')).status).toBe(200);
    expect((await request(app).get('/products').set('Authorization', 'Bearer nope')).status).toBe(401);
  });

  it('rejects unauthenticated requests before parsing their body', async () => {
    const { app } = appFor({ Product }, 1, { auth: { header: 'authorization' } });
    const res = await request(app).post('/products').set('Content-Type', 'application/json').send('{oops');
    expect(res.status).toBe(401);
  });
});

describe('seed files (#26)', () => {
  const resources = resourcesFromModule({ UserSchema: z.object({ id: z.number().int(), name: z.string() }) });
  const write = (data: unknown) => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'mockhttpkit-seed-')), 'seed.json');
    writeFileSync(file, JSON.stringify(data));
    return file;
  };

  it('warns about duplicate ids and about two keys for one resource', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seed = loadSeedFile(
      write({ users: [{ id: 1, name: 'a' }], UserSchema: [{ id: 2, name: 'b' }, { id: 2, name: 'c' }] }),
      resources,
    );
    expect(seed.users).toEqual([{ id: 2, name: 'c' }]);
    const messages = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(messages).toMatch(/Both "users" and "UserSchema".*later key wins/);
    expect(messages).toMatch(/Duplicate id 2 .*records 0 and 1/);
  });

  it('names the index of a non-object record', () => {
    expect(() => loadSeedFile(write({ users: [{ id: 1, name: 'a' }, 'oops'] }), resources)).toThrow(
      /Invalid record users\[1\].*must be a JSON object/,
    );
  });
});
