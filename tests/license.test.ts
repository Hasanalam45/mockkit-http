import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { GUMROAD_PRODUCT_ID, GUMROAD_VERIFY_URL, hashKey, MemoryLicenseCache, resolveLicenseKey, verifyLicense } from '../src/license';

const DAY = 24 * 60 * 60 * 1000;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function mockFetch(impl: () => Response | Promise<Response>) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => impl()) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

describe('verifyLicense', () => {
  it('returns invalid without calling Gumroad when no key is given', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({}));
    const result = await verifyLicense('', { productId: 'prod_test', fetchImpl, cache: new MemoryLicenseCache() });
    expect(result).toMatchObject({ valid: false, source: 'none' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends the product id and key to Gumroad without incrementing uses', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ success: true, purchase: { email: 'a@b.co' } }));
    const result = await verifyLicense('  KEY-123  ', { fetchImpl, productId: 'prod_1', cache: new MemoryLicenseCache() });

    expect(result).toEqual({ valid: true, source: 'network', email: 'a@b.co' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(GUMROAD_VERIFY_URL);
    const params = new URLSearchParams(String(init?.body));
    expect(params.get('product_id')).toBe('prod_1');
    expect(params.get('license_key')).toBe('KEY-123');
    expect(params.get('increment_uses_count')).toBe('false');
  });

  it('caches successes (hashed) and skips the network while fresh', async () => {
    const cache = new MemoryLicenseCache();
    let now = 1_000_000;
    const fetchImpl = mockFetch(() => jsonResponse({ success: true, purchase: {} }));

    await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache, now: () => now });
    expect(cache.entry?.keyHash).toBe(hashKey('KEY'));
    expect(JSON.stringify(cache.entry)).not.toContain('"KEY"');

    now += 60 * 60 * 1000; // +1h
    expect(await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache, now: () => now })).toMatchObject({ valid: true, source: 'cache' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now += DAY; // cache expired -> re-verify
    await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache, now: () => now });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not reuse a cache entry for a different key', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('OTHER'), verifiedAt: Date.now() });
    const fetchImpl = mockFetch(() => jsonResponse({ success: false, message: 'That license does not exist' }, 404));
    expect(await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache })).toMatchObject({ valid: false, source: 'network' });
  });

  it.each([
    [{ refunded: true }, /refunded/],
    [{ chargebacked: true }, /charged back/],
    [{ disputed: true }, /disputed/],
    [{ subscription_cancelled_at: '2024-01-01' }, /no longer active/],
  ])('rejects purchases with %o', async (purchase, reason) => {
    const fetchImpl = mockFetch(() => jsonResponse({ success: true, purchase }));
    const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache: new MemoryLicenseCache() });
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(reason);
  });

  it('clears the cache when Gumroad definitively rejects a previously valid key', async () => {
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('KEY'), verifiedAt: 0 });
    const fetchImpl = mockFetch(() => jsonResponse({ success: false, message: 'nope' }, 404));
    const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache, now: () => 2 * DAY });
    expect(result.valid).toBe(false);
    expect(cache.entry).toBeUndefined();
  });

  describe('offline grace', () => {
    const offline = () => mockFetch(() => Promise.reject(new TypeError('fetch failed')));
    const serverError = () => mockFetch(() => jsonResponse({ error: 'boom' }, 503));

    it.each([
      ['network error', offline],
      ['Gumroad 5xx', serverError],
    ])('stays valid on %s if verified within 7 days', async (_label, makeFetch) => {
      const cache = new MemoryLicenseCache();
      cache.write({ keyHash: hashKey('KEY'), verifiedAt: 0, email: 'a@b.co' });
      const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: makeFetch(), cache, now: () => 3 * DAY });
      expect(result).toMatchObject({ valid: true, source: 'offline-grace', email: 'a@b.co' });
      expect(cache.entry).toBeDefined(); // grace must not wipe the cache
    });

    it('expires after the grace period', async () => {
      const cache = new MemoryLicenseCache();
      cache.write({ keyHash: hashKey('KEY'), verifiedAt: 0 });
      const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: offline(), cache, now: () => 8 * DAY });
      expect(result.valid).toBe(false);
      expect(result.reason).toMatch(/Could not reach Gumroad/);
    });

    it('is invalid when offline and never activated', async () => {
      const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: offline(), cache: new MemoryLicenseCache() });
      expect(result.valid).toBe(false);
    });

    it('times out slow requests and treats them as offline', async () => {
      const hanging = vi.fn(
        (_url: unknown, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          }),
      ) as unknown as typeof fetch;
      const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: hanging, cache: new MemoryLicenseCache(), timeoutMs: 50 });
      expect(result).toMatchObject({ valid: false, source: 'none' });
    });
  });
});

describe('resolveLicenseKey', () => {
  it('prefers the flag, then MOCKHTTPKIT_LICENSE', () => {
    expect(resolveLicenseKey('flag', { MOCKHTTPKIT_LICENSE: 'env' })).toBe('flag');
    expect(resolveLicenseKey(undefined, { MOCKHTTPKIT_LICENSE: ' env ' })).toBe('env');
    expect(resolveLicenseKey(undefined, {})).toBeUndefined();
  });
});

describe('robustness', () => {
  it('refuses to verify with the placeholder product id, without a network call (#30a)', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ success: true, purchase: {} }));
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('KEY'), verifiedAt: Date.now() });
    const result = await verifyLicense('KEY', { fetchImpl, cache });
    expect(GUMROAD_PRODUCT_ID).toMatch(/^REPLACE_WITH/);
    expect(result).toMatchObject({ valid: false, source: 'none' });
    expect(result.reason).toMatch(/no Gumroad product configured/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('the release guard script fails while placeholders are present (#30b)', () => {
    const script = path.join(__dirname, '..', 'scripts', 'check-release.mjs');
    const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/placeholder/i);
  });

  it('times out a response whose body stalls (#14)', async () => {
    const stalled = mockFetch(() => new Response(new ReadableStream({ start() {} }), { status: 200 }));
    const started = Date.now();
    const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: stalled, cache: new MemoryLicenseCache(), timeoutMs: 100 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result).toMatchObject({ valid: false, source: 'none' });
    expect(result.reason).toMatch(/no answer within 100ms/);
  });

  it('treats a non-JSON 4xx (proxy / HTML page) as transient (#29)', async () => {
    const html = mockFetch(() => new Response('<html>Proxy Authentication Required</html>', { status: 407 }));
    const cache = new MemoryLicenseCache();
    cache.write({ keyHash: hashKey('KEY'), verifiedAt: 0 });
    const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: html, cache, now: () => 2 * DAY });
    expect(result).toMatchObject({ valid: true, source: 'offline-grace' });
    expect(result.reason).toMatch(/could not be reached or returned an unexpected response/);
  });

  it('a definitive rejection stays invalid even if clearing the cache throws (#15)', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ success: false, message: 'nope' }, 404));
    const cache = {
      read: () => ({ keyHash: hashKey('KEY'), verifiedAt: 0 }),
      write: () => {
        throw new Error('EACCES');
      },
      clear: () => {
        throw new Error('EACCES');
      },
    };
    const result = await verifyLicense('KEY', { productId: 'prod_test', fetchImpl, cache, now: () => 2 * DAY });
    expect(result).toMatchObject({ valid: false, source: 'network', reason: 'nope' });

    const ok = mockFetch(() => jsonResponse({ success: true, purchase: {} }));
    expect(await verifyLicense('KEY', { productId: 'prod_test', fetchImpl: ok, cache, now: () => 2 * DAY })).toMatchObject({
      valid: true,
      source: 'network',
    });
  });
});
