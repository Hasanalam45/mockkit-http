import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachPersistence } from '../src/persistence';
import { startMockServer } from '../src/server';
import { MemoryStore } from '../src/store';

const validLicense = {
  productId: 'prod_test',
  cache: { read: () => undefined, write: () => {}, clear: () => {} },
  fetchImpl: (async () => new Response(JSON.stringify({ success: true, purchase: {} }), { status: 200 })) as typeof fetch,
};

const tmpDir = () => mkdtempSync(path.join(os.tmpdir(), 'mockhttpkit-srv-'));

/** A schema file with a numeric-id resource, a bigint field and a no-id resource. */
function schemaFile(dir: string, extra = '') {
  const file = path.join(dir, 'schema.ts');
  writeFileSync(
    file,
    `import { z } from 'zod';
export const Item = z.object({ id: z.number().int(), name: z.string(), big: z.bigint() });
export const Tag = z.object({ label: z.string() });
${extra}`,
  );
  return file;
}

const json = (url: string, method = 'GET', body?: unknown) =>
  fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

function hasIpv6Loopback() {
  return Object.values(os.networkInterfaces()).some((list) => list?.some((i) => i.family === 'IPv6' && i.internal));
}

afterEach(() => vi.restoreAllMocks());

describe('binding (#1)', () => {
  it('serves localhost on 127.0.0.1 (and ::1 when available) on the same port', async () => {
    const running = await startMockServer({ schema: schemaFile(tmpDir()), port: 0, count: 1 });
    try {
      const port = new URL(running.url).port;
      expect((await fetch(`http://127.0.0.1:${port}/items`)).status).toBe(200);
      if (hasIpv6Loopback()) {
        expect(running.servers).toHaveLength(2);
        expect((await fetch(`http://[::1]:${port}/items`)).status).toBe(200);
      }
    } finally {
      await running.close();
    }
    expect(running.servers.every((s) => !s.listening)).toBe(true);
  });

  it('closes promptly even with an open keep-alive connection', async () => {
    const running = await startMockServer({ schema: schemaFile(tmpDir()), port: 0, count: 1 });
    const agent = new http.Agent({ keepAlive: true });
    const port = Number(new URL(running.url).port);
    await new Promise<void>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/items', agent }, (res) => {
        res.resume();
        res.on('end', resolve);
      }).on('error', reject);
    });
    const started = Date.now();
    await running.close();
    expect(Date.now() - started).toBeLessThan(2000);
    agent.destroy();
  });
});

describe('persistence', () => {
  const start = (schema: string, dataFile: string) =>
    startMockServer({ schema, port: 0, count: 2, persist: dataFile, licenseKey: 'k', licenseOptions: validLicense });

  it('does not leak process listeners across restarts and flushes on close (P1)', async () => {
    const dir = tmpDir();
    const schema = schemaFile(dir);
    const dataFile = path.join(dir, 'data.json');
    const before = process.listenerCount('exit');
    for (let i = 0; i < 3; i++) {
      const running = await start(schema, dataFile);
      await json(`${running.url}/tags`, 'POST', { label: `t${i}` });
      await running.close(); // no waiting for the debounce: close() must flush
      const saved = JSON.parse(readFileSync(dataFile, 'utf8'));
      expect(saved.tags.map((t: { label: string }) => t.label)).toContain(`t${i}`);
    }
    expect(process.listenerCount('exit')).toBe(before);
  });

  it('round-trips bigint fields and id high-water marks (#4, #21)', async () => {
    const dir = tmpDir();
    const schema = schemaFile(dir);
    const dataFile = path.join(dir, 'data.json');
    const warn = vi.spyOn(console, 'warn');

    const first = await start(schema, dataFile);
    const created = (await (await json(`${first.url}/items`, 'POST', { name: 'n', big: '12345678901234567890' })).json()) as Record<string, unknown>;
    expect(created).toMatchObject({ id: 3, big: '12345678901234567890' });
    expect((await json(`${first.url}/items/3`, 'DELETE')).status).toBe(204);
    await first.close();
    expect(JSON.parse(readFileSync(dataFile, 'utf8'))._mockhttpkit).toEqual({ version: 1, lastIds: { items: 3 } });

    const second = await start(schema, dataFile);
    try {
      const items = (await (await fetch(`${second.url}/items`)).json()) as Array<{ big: string }>;
      expect(items).toHaveLength(2); // reloaded, not regenerated
      expect(items.every((i) => /^\d+$/.test(i.big))).toBe(true);
      const next = (await (await json(`${second.url}/items`, 'POST', { name: 'm', big: 1 })).json()) as { id: number };
      expect(next.id).toBe(4);
    } finally {
      await second.close();
    }
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).not.toMatch(/_mockhttpkit|regenerating/);
  });

  it('moves a corrupt data file aside instead of overwriting it (#5)', async () => {
    const dir = tmpDir();
    const dataFile = path.join(dir, 'data.json');
    writeFileSync(dataFile, '{ this is not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const running = await start(schemaFile(dir), dataFile);
    await running.close();
    const moved = readdirSync(dir).filter((f) => f.startsWith('data.json.corrupt-'));
    expect(moved).toHaveLength(1);
    expect(readFileSync(path.join(dir, moved[0]), 'utf8')).toBe('{ this is not json');
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(moved[0]);
    expect(JSON.parse(readFileSync(dataFile, 'utf8')).items).toHaveLength(2);
  });

  it('keeps unknown resources and backs up records the schema now rejects (#6)', async () => {
    const dir = tmpDir();
    const dataFile = path.join(dir, 'data.json');
    const original = {
      legacy: [{ id: 1, anything: true }],
      items: [{ id: 1, name: 42, big: '1' }], // name no longer valid
      tags: [{ id: 'a', label: 'kept' }],
    };
    writeFileSync(dataFile, JSON.stringify(original));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const running = await start(schemaFile(dir), dataFile);
    await running.close();

    const saved = JSON.parse(readFileSync(dataFile, 'utf8'));
    expect(saved.legacy).toEqual(original.legacy);
    expect(saved.tags).toEqual(original.tags);
    const backups = readdirSync(dir).filter((f) => f.startsWith('data.json.bak-'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(dir, backups[0]), 'utf8'))).toEqual(original);
  });

  it('logs failed background writes instead of crashing (P2)', async () => {
    const dir = tmpDir();
    const dataFile = path.join(dir, 'data.json');
    const store = new MemoryStore();
    const handle = attachPersistence(store, dataFile, { debounceMs: 10 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Replace the data file with a directory so the atomic rename fails.
    rmSync(dataFile);
    mkdirSync(dataFile);
    store.upsert('things', { id: 1 });
    await new Promise((r) => setTimeout(r, 800));
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/Could not save data/);
    handle.detach();
    expect(existsSync(dataFile)).toBe(true);
  });
});
