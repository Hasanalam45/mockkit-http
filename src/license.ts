/**
 * Mockhttpkit Pro license validation against Gumroad's license verification API.
 *
 * Flow (see LICENSE-CHECK.md for the full write-up):
 *   1. A fresh cached success (< 24h old) for the same key -> valid, no network.
 *   2. Otherwise POST https://api.gumroad.com/v2/licenses/verify.
 *        - success + not refunded/charged back -> valid, cache it.
 *        - a definitive "no" (a JSON answer with success:false, refunded, ...) -> invalid, clear the cache.
 *   3. Network error, timeout (body included), Gumroad 5xx/429 or a non-JSON answer
 *      (proxy / captive portal page) -> "offline grace": if a previous
 *      success for this key is < 7 days old, stay valid; otherwise invalid.
 *
 * The raw key is never written to disk — only its SHA-256 hash.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Gumroad product ID for Mockhttpkit Pro. Find it on your Gumroad product page
 * (Product > Content > "License key" section) and paste it here before publishing.
 */
export const GUMROAD_PRODUCT_ID = 'REPLACE_WITH_MOCKHTTPKIT_GUMROAD_PRODUCT_ID';

export const GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export type LicenseSource = 'network' | 'cache' | 'offline-grace' | 'none';

export interface LicenseStatus {
  valid: boolean;
  /** Where the answer came from. */
  source: LicenseSource;
  /** Human-readable reason, mainly for failures. */
  reason?: string;
  /** Purchaser email, when Gumroad returned it. */
  email?: string;
}

/** What we persist between runs. Never contains the raw key. */
export interface LicenseCacheEntry {
  keyHash: string;
  /** Epoch ms of the last successful online verification. */
  verifiedAt: number;
  email?: string;
}

/** Pluggable cache storage (a JSON file for the CLI; in-memory in tests). */
export interface LicenseCache {
  read(): LicenseCacheEntry | undefined;
  write(entry: LicenseCacheEntry): void;
  clear(): void;
}

export interface VerifyOptions {
  productId?: string;
  cache?: LicenseCache;
  fetchImpl?: typeof fetch;
  /** Current time, injectable for tests. */
  now?: () => number;
  /** How long a successful check is trusted without re-verifying. Default 24h. */
  cacheTtlMs?: number;
  /** How long a successful check keeps working while Gumroad is unreachable. Default 7 days. */
  offlineGraceMs?: number;
  /** Network timeout. Default 8s. */
  timeoutMs?: number;
}

export function hashKey(key: string): string {
  return createHash('sha256').update(key.trim()).digest('hex');
}

/** Stores the cache as JSON at `~/.mockhttpkit/license.json` (or a custom path). */
export class FileLicenseCache implements LicenseCache {
  constructor(readonly filePath: string = path.join(os.homedir(), '.mockhttpkit', 'license.json')) {}

  read(): LicenseCacheEntry | undefined {
    try {
      const entry = JSON.parse(readFileSync(this.filePath, 'utf8'));
      return typeof entry?.keyHash === 'string' && typeof entry?.verifiedAt === 'number' ? entry : undefined;
    } catch {
      return undefined;
    }
  }

  write(entry: LicenseCacheEntry): void {
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      writeFileSync(this.filePath, JSON.stringify(entry, null, 2));
    } catch {
      // A read-only home directory shouldn't break the CLI; we just lose caching.
    }
  }

  clear(): void {
    rmSync(this.filePath, { force: true });
  }
}

/** Minimal in-memory cache, handy for tests and programmatic use. */
export class MemoryLicenseCache implements LicenseCache {
  entry?: LicenseCacheEntry;
  read() {
    return this.entry;
  }
  write(entry: LicenseCacheEntry) {
    this.entry = entry;
  }
  clear() {
    this.entry = undefined;
  }
}

/** Subset of Gumroad's response that we rely on. */
interface GumroadVerifyResponse {
  success: boolean;
  message?: string;
  purchase?: {
    email?: string;
    refunded?: boolean;
    disputed?: boolean;
    chargebacked?: boolean;
    subscription_ended_at?: string | null;
    subscription_cancelled_at?: string | null;
    subscription_failed_at?: string | null;
  };
}

/** Thrown for failures where we can't tell whether the key is valid. */
class TransientLicenseError extends Error {}

const UNEXPECTED_RESPONSE =
  'Gumroad could not be reached or returned an unexpected response — check your connection/proxy';

/** Calls Gumroad. Resolves to a definitive answer or throws TransientLicenseError. */
async function callGumroad(
  key: string,
  productId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ valid: boolean; reason?: string; email?: string }> {
  const controller = new AbortController();
  // The timeout covers the whole exchange, body included: a response whose
  // stream stalls after the headers must not hang `mockhttpkit start`.
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const timedOut = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => reject(new TransientLicenseError(`Could not reach Gumroad: no answer within ${timeoutMs}ms`)),
      { once: true },
    );
  });
  timedOut.catch(() => {}); // only ever observed through Promise.race

  try {
    let res: Response;
    try {
      res = await Promise.race([
        fetchImpl(GUMROAD_VERIFY_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            product_id: productId,
            license_key: key.trim(),
            // Verifying shouldn't count as a new activation.
            increment_uses_count: 'false',
          }).toString(),
          signal: controller.signal,
        }),
        timedOut,
      ]);
    } catch (err) {
      if (err instanceof TransientLicenseError) throw err;
      throw new TransientLicenseError(`Could not reach Gumroad: ${(err as Error).message}`);
    }

    if (res.status >= 500 || res.status === 429) {
      throw new TransientLicenseError(`Gumroad returned HTTP ${res.status}`);
    }

    let body: GumroadVerifyResponse;
    try {
      body = (await Promise.race([res.json(), timedOut])) as GumroadVerifyResponse;
    } catch (err) {
      // A non-JSON answer (captive portal, proxy error page) says nothing about the key.
      if (err instanceof TransientLicenseError) throw err;
      throw new TransientLicenseError(UNEXPECTED_RESPONSE);
    }
    if (!body || typeof body !== 'object') throw new TransientLicenseError(UNEXPECTED_RESPONSE);

    // Gumroad answers unknown keys with HTTP 404 + { success: false, message }.
    if (!body.success) return { valid: false, reason: body.message ?? 'License key not recognised' };

    const p = body.purchase ?? {};
    if (p.refunded) return { valid: false, reason: 'This purchase was refunded' };
    if (p.chargebacked || p.disputed) return { valid: false, reason: 'This purchase was disputed or charged back' };
    if (p.subscription_ended_at || p.subscription_cancelled_at || p.subscription_failed_at) {
      return { valid: false, reason: 'This subscription is no longer active' };
    }
    return { valid: true, email: p.email };
  } finally {
    clearTimeout(timer);
  }
}

/** Verifies a license key. Never throws — failures come back as `{ valid: false }`. */
export async function verifyLicense(key: string | undefined, options: VerifyOptions = {}): Promise<LicenseStatus> {
  const {
    productId = GUMROAD_PRODUCT_ID,
    cache = new FileLicenseCache(),
    fetchImpl = globalThis.fetch,
    now = Date.now,
    cacheTtlMs = DAY,
    offlineGraceMs = 7 * DAY,
    timeoutMs = 8000,
  } = options;

  if (!key || !key.trim()) return { valid: false, source: 'none', reason: 'No license key provided' };

  // Release guard: an unconfigured build must not send keys to Gumroad (or
  // trust old cache entries) with a placeholder product id.
  if (productId.startsWith('REPLACE_WITH')) {
    return {
      valid: false,
      source: 'none',
      reason: 'This build of mockhttpkit has no Gumroad product configured (maintainer: set GUMROAD_PRODUCT_ID in src/license.ts)',
    };
  }

  const keyHash = hashKey(key);
  let cached: LicenseCacheEntry | undefined;
  try {
    cached = cache.read();
  } catch {
    cached = undefined;
  }
  const cachedForKey = cached?.keyHash === keyHash ? cached : undefined;
  const age = cachedForKey ? now() - cachedForKey.verifiedAt : Infinity;

  // 1. Fresh cache hit: skip the network entirely.
  if (cachedForKey && age >= 0 && age < cacheTtlMs) {
    return { valid: true, source: 'cache', email: cachedForKey.email };
  }

  let result: { valid: boolean; reason?: string; email?: string };
  try {
    // 2. Ask Gumroad.
    result = await callGumroad(key, productId, fetchImpl, timeoutMs);
  } catch (err) {
    // 3. Couldn't get an answer: fall back to the last known-good verification.
    const reason = err instanceof Error ? err.message : String(err);
    if (cachedForKey && age >= 0 && age < offlineGraceMs) {
      return { valid: true, source: 'offline-grace', email: cachedForKey.email, reason };
    }
    return { valid: false, source: 'none', reason: `${reason}. Connect to the internet to activate Mockhttpkit Pro.` };
  }

  // Cache failures are outside the try above on purpose: a definitive "no"
  // must stay a "no" even if the cache can't be cleared, never offline grace.
  if (result.valid) {
    try {
      cache.write({ keyHash, verifiedAt: now(), email: result.email });
    } catch {
      // Losing the cache only means re-verifying next time.
    }
    return { valid: true, source: 'network', email: result.email };
  }
  if (cachedForKey) {
    try {
      cache.clear();
    } catch {
      // Still reported as invalid. (A stale entry could only matter on a later
      // offline run, and the next online check retries the clear.)
    }
  }
  return { valid: false, source: 'network', reason: result.reason };
}

/** Resolves the license key from the `--license` flag or the MOCKHTTPKIT_LICENSE env var. */
export function resolveLicenseKey(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = flag ?? env.MOCKHTTPKIT_LICENSE;
  return key?.trim() || undefined;
}
