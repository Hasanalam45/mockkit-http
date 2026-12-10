/**
 * Pro feature: persist the store to a JSON file so data survives restarts.
 *
 * File layout: `{ "_mockhttpkit": { "version": 1, "lastIds": {...} }, "users": [...], ... }`.
 * Mockhttpkit never silently destroys data it can't use: an unparseable file is
 * moved aside, a file with records the current schema rejects is backed up,
 * and keys for resources that no longer exist are written back untouched.
 */
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { META_KEY, normalizeSnapshot } from './data';
import { jsonReplacer } from './json';
import type { ResourceDefinition } from './schema';
import type { MemoryStore, StoreSnapshot } from './store';
import { isPlainObject } from './validate';

export const DEFAULT_DATA_FILE = '.mockhttpkit-data.json';

/** What `loadPersisted` found in the data file. */
export interface PersistedData {
  /** Valid records per resource. */
  snapshot: StoreSnapshot;
  /** Top-level keys matching no current resource; written back as-is. */
  passthrough: Record<string, unknown>;
  /** Saved numeric-id high-water marks (see MemoryStore.lastIds). */
  lastIds: Record<string, unknown>;
  /** The file exists but isn't a JSON object; it's moved aside before the first write. */
  corrupt: boolean;
  /** Resources whose saved records the schema rejected (they get regenerated). */
  invalid: string[];
}

/**
 * Loads previously persisted data. Resources whose saved records no longer
 * match the (possibly edited) schema are dropped with a warning and will be
 * regenerated, rather than crashing the server.
 */
export function loadPersisted(filePath: string, resources: ResourceDefinition[]): PersistedData {
  const out: PersistedData = { snapshot: {}, passthrough: {}, lastIds: {}, corrupt: false, invalid: [] };
  if (!existsSync(filePath)) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`[mockhttpkit] Could not parse ${filePath} (${(err as Error).message}); starting fresh.`);
    return { ...out, corrupt: true };
  }
  if (!isPlainObject(raw)) {
    console.warn(`[mockhttpkit] ${filePath} does not contain a JSON object; starting fresh.`);
    return { ...out, corrupt: true };
  }
  for (const [key, value] of Object.entries(raw)) {
    if (key === META_KEY) {
      if (isPlainObject(value) && isPlainObject(value.lastIds)) out.lastIds = value.lastIds;
      continue;
    }
    if (!resources.some((r) => r.name === key || r.exportName === key)) {
      out.passthrough[key] = value;
      console.warn(`[mockhttpkit] "${key}" in ${filePath} matches no schema export; keeping it in the file untouched.`);
      continue;
    }
    try {
      Object.assign(out.snapshot, normalizeSnapshot({ [key]: value }, resources, filePath));
    } catch (err) {
      out.invalid.push(key);
      console.warn(`[mockhttpkit] ${(err as Error).message} — regenerating "${key}".`);
    }
  }
  return out;
}

/** Synchronous sleep, for the brief rename retries below. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * `renameSync` that retries EPERM / EBUSY / EACCES a few times: on Windows,
 * antivirus and indexers briefly lock freshly written files.
 */
function renameWithRetry(from: string, to: string, retries = 3): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= retries || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err;
      sleepSync(50 * (attempt + 1));
    }
  }
}

/** Writes JSON atomically (temp file + rename) so a crash can't leave half a file. */
export function writeSnapshot(filePath: string, data: unknown): void {
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, jsonReplacer, 2));
  renameWithRetry(tmp, filePath);
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** Moves a corrupt file aside, or backs up a file whose records are about to be regenerated. */
function preserveOriginal(filePath: string, loaded: PersistedData): void {
  if (!existsSync(filePath)) return;
  if (loaded.corrupt) {
    const dest = `${filePath}.corrupt-${timestamp()}`;
    renameWithRetry(filePath, dest);
    console.warn(`[mockhttpkit] Moved the unreadable data file to ${dest}`);
  } else if (loaded.invalid.length > 0) {
    const dest = `${filePath}.bak-${timestamp()}`;
    copyFileSync(filePath, dest);
    console.warn(
      `[mockhttpkit] Saved ${loaded.invalid.join(', ')} records no longer match the schema and were regenerated; ` +
        `the previous data file was backed up to ${dest}`,
    );
  }
}

export interface PersistenceHandle {
  /** Writes the store now. Never throws (failures are logged). */
  flush(): void;
  /** Stops tracking the store and removes the process 'exit' hook. */
  detach(): void;
}

/**
 * Hooks the store so every mutation schedules a debounced write, and flushes
 * synchronously on process exit. Writes once immediately so the file exists.
 */
export function attachPersistence(
  store: MemoryStore,
  filePath: string,
  options: { loaded?: PersistedData; debounceMs?: number } = {},
): PersistenceHandle {
  const { loaded, debounceMs = 150 } = options;
  if (loaded) preserveOriginal(filePath, loaded);
  const passthrough = loaded?.passthrough ?? {};

  let timer: NodeJS.Timeout | undefined;
  const write = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    writeSnapshot(filePath, {
      [META_KEY]: { version: 1, lastIds: store.lastIds() },
      ...passthrough,
      ...store.snapshot(),
    });
  };
  // A failed background write (disk full, file locked) must not crash the server.
  const flush = () => {
    try {
      write();
    } catch (err) {
      console.warn(`[mockhttpkit] Could not save data to ${filePath}: ${(err as Error).message}. Will retry on the next change.`);
    }
  };
  const onChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };
  const onExit = () => {
    if (timer) flush();
  };
  const detach = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (store.onChange === onChange) store.onChange = undefined;
    process.off('exit', onExit);
  };

  store.onChange = onChange;
  process.on('exit', onExit);
  try {
    write(); // an unwritable path should fail loudly at startup
  } catch (err) {
    detach();
    throw err;
  }
  return { flush, detach };
}
