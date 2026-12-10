import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Faker, en } from '@faker-js/faker';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp, describeRoutes } from '../src/app';
import { loadSeedFile, populateStore } from '../src/data';
import { MemoryLicenseCache } from '../src/license';
import { loadSchemaFile, type ResourceDefinition } from '../src/schema';
import { ProFeatureError, startMockServer } from '../src/server';
import { MemoryStore } from '../src/store';

const fixture = path.join(__dirname, 'fixtures', 'schema.ts');
let resources: ResourceDefinition[];

beforeAll(async () => {
  resources = await loadSchemaFile(fixture);
});

function makeApp(count = 10, options = {}) {
  const store = new MemoryStore();
  const faker = new Faker({ locale: [en] });
  faker.seed(1);
  populateStore(store, resources, { count, faker });
  return { app: createApp(resources, store, options), store };
}

const validUser = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  firstName: 'Ada',
  website: 'https://ada.dev',
  age: 36,
  isAdmin: true,
  role: 'admin',
  createdAt: '2024-01-01T00:00:00.000Z',
  address: { city: 'London', zipCode: 'N1' },
};

describe('route generation', () => {
  it('describes 6 routes per resource', () => {
    const routes = describeRoutes(resources);
    expect(routes).toHaveLength(resources.length * 6);
    expect(routes).toContainEqual({ method: 'GET', path: '/users/:id' });
    expect(routes).toContainEqual({ method: 'DELETE', path: '/products/:id' });
  });

  it('GET / lists resources', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.body.resources.map((r: { name: string }) => r.name)).toEqual(['categories', 'products', 'users']);
  });

  it('GET /resource returns `count` items by default', async () => {
    const { app } = makeApp(10);
    const res = await request(app).get('/users');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(10);
    expect(res.headers['x-total-count']).toBe('10');
  });

  it('supports _limit, _offset and field filters', async () => {
    const { app } = makeApp(10);
    expect((await request(app).get('/products?_limit=3&_offset=2')).body.map((p: { id: number }) => p.id)).toEqual([3, 4, 5]);
    expect((await request(app).get('/products?id=7')).body).toHaveLength(1);
  });

  it('GET /resource/:id returns one item or 404', async () => {
    const { app, store } = makeApp();
    const first = store.list('users')[0];
    expect((await request(app).get(`/users/${first.id}`)).body.id).toBe(first.id);
    expect((await request(app).get('/products/2')).body.id).toBe(2);
    expect((await request(app).get('/users/nope')).status).toBe(404);
  });

  it('POST validates, assigns an id and stores the item', async () => {
    const { app } = makeApp(2);
    const created = await request(app).post('/users').send(validUser);
    expect(created.status).toBe(201);
    expect(created.body.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(created.body.createdAt).toBe('2024-01-01T00:00:00.000Z');
    expect((await request(app).get('/users')).body).toHaveLength(3);

    const product = await request(app)
      .post('/products')
      .send({ title: 'Lamp', price: 10, status: 'active', sku: 'ABC123' });
    expect(product.body.id).toBe(3);
  });

  it('POST rejects invalid bodies with field-level issues', async () => {
    const { app } = makeApp();
    const res = await request(app).post('/users').send({ ...validUser, age: 5, email: 42 });
    expect(res.status).toBe(400);
    expect(res.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(['age', 'email']);
  });

  it('PUT replaces, PATCH merges, DELETE removes', async () => {
    const { app, store } = makeApp(3);
    const id = store.list('users')[0].id;

    const put = await request(app).put(`/users/${id}`).send(validUser);
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ id, name: 'Ada Lovelace' });

    const patch = await request(app).patch(`/users/${id}`).send({ name: 'Grace Hopper' });
    expect(patch.body).toMatchObject({ id, name: 'Grace Hopper', email: 'ada@example.com' });

    expect((await request(app).delete(`/users/${id}`)).status).toBe(204);
    expect((await request(app).get(`/users/${id}`)).status).toBe(404);
    expect((await request(app).delete(`/users/${id}`)).status).toBe(404);
  });

  it('injects ids for schemas without an id field', async () => {
    const { app } = makeApp(1);
    const res = await request(app).post('/categories').send({ label: 'Books' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ label: 'Books' });
    expect(res.body.id).toBeTypeOf('string');
  });

  it('returns JSON 404s for unknown routes and 400 for bad JSON', async () => {
    const { app } = makeApp();
    expect((await request(app).get('/nothing')).status).toBe(404);
    const bad = await request(app).post('/users').set('Content-Type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
  });

  it('applies the --delay option', async () => {
    const { app } = makeApp(1, { delay: 120 });
    const start = Date.now();
    await request(app).get('/users');
    expect(Date.now() - start).toBeGreaterThanOrEqual(100);
  });
});

describe('pro features (unit level)', () => {
  it('auth simulation requires the configured header and token', async () => {
    const { app } = makeApp(1, { auth: { header: 'authorization', token: 's3cret' } });
    expect((await request(app).get('/users')).status).toBe(401);
    expect((await request(app).get('/users').set('Authorization', 'Bearer wrong')).status).toBe(401);
    expect((await request(app).get('/users').set('Authorization', 'Bearer s3cret')).status).toBe(200);
  });

  it('auth simulation without a token accepts any value of a custom header', async () => {
    const { app } = makeApp(1, { auth: { header: 'x-api-key' } });
    expect((await request(app).get('/users')).status).toBe(401);
    expect((await request(app).get('/users').set('X-API-Key', 'anything')).status).toBe(200);
  });

  it('seed files are validated and keyed by resource or export name', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mockhttpkit-'));
    const good = path.join(dir, 'seed.json');
    writeFileSync(good, JSON.stringify({ UserSchema: [validUser], products: [] }));
    const seed = loadSeedFile(good, resources);
    expect(seed.users).toHaveLength(1);
    expect(seed.products).toEqual([]);

    const bad = path.join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ users: [{ name: 1 }] }));
    expect(() => loadSeedFile(bad, resources)).toThrow(/Invalid record users\[0\]/);
  });
});

describe('startMockServer', () => {
  const invalidLicense = {
    productId: 'prod_test',
    cache: new MemoryLicenseCache(),
    fetchImpl: (async () => new Response(JSON.stringify({ success: false, message: 'nope' }), { status: 404 })) as typeof fetch,
  };
  const validLicense = {
    productId: 'prod_test',
    cache: new MemoryLicenseCache(),
    fetchImpl: (async () => new Response(JSON.stringify({ success: true, purchase: {} }), { status: 200 })) as typeof fetch,
  };

  it('starts a free-tier server on a random port', async () => {
    const running = await startMockServer({ schema: fixture, port: 0, count: 4 });
    try {
      const res = await fetch(`${running.url}/products`);
      expect(await res.json()).toHaveLength(4);
      expect(running.license.valid).toBe(false);
    } finally {
      await running.close();
    }
  });

  it('refuses Pro flags without a valid license', async () => {
    await expect(
      startMockServer({ schema: fixture, port: 0, persist: true, licenseKey: 'bad', licenseOptions: invalidLicense }),
    ).rejects.toBeInstanceOf(ProFeatureError);
  });

  it('persists data across restarts with a valid license', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mockhttpkit-'));
    const dataFile = path.join(dir, 'data.json');
    const opts = { schema: fixture, port: 0, count: 2, persist: dataFile, licenseKey: 'good', licenseOptions: validLicense };

    const first = await startMockServer(opts);
    await fetch(`${first.url}/categories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Persisted!' }),
    });
    await first.close();
    await new Promise((r) => setTimeout(r, 300)); // let the debounced write land
    expect(JSON.parse(readFileSync(dataFile, 'utf8')).categories).toHaveLength(3);

    const second = await startMockServer(opts);
    try {
      const labels = ((await (await fetch(`${second.url}/categories`)).json()) as Array<{ label: string }>).map((c) => c.label);
      expect(labels).toContain('Persisted!');
    } finally {
      await second.close();
    }
  });
});
