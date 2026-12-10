/**
 * High-level orchestration: load schemas, check Pro entitlement, fill the
 * store, and start listening. Used by the CLI and exposed programmatically.
 */
import { createServer, type RequestListener, type Server } from 'node:http';
import path from 'node:path';
import type { Faker } from '@faker-js/faker';
import { type AuthSimulation, createApp } from './app';
import { loadSeedFile, populateStore } from './data';
import { type LicenseStatus, type VerifyOptions, verifyLicense } from './license';
import { PRO_LAUNCHED } from './launch';
import { attachPersistence, DEFAULT_DATA_FILE, loadPersisted } from './persistence';
import { loadSchemaFile, type ResourceDefinition } from './schema';
import { MemoryStore } from './store';

export interface MockServerOptions {
  schema: string;
  port?: number;
  host?: string;
  count?: number;
  delay?: number;
  faker?: Faker;
  // ---- Pro ----
  licenseKey?: string;
  /** Persist data across restarts. `true` uses `.mockhttpkit-data.json` in the cwd. */
  persist?: boolean | string;
  /** Require an auth header on every request. */
  auth?: AuthSimulation;
  /** Path to a JSON file with seed records. */
  seed?: string;
  /** Overrides for license verification (tests / custom cache location). */
  licenseOptions?: VerifyOptions;
}

export interface RunningMockServer {
  url: string;
  /** The first (for `localhost`: the 127.0.0.1) HTTP server. */
  server: Server;
  /** Every listening HTTP server (`localhost` binds both 127.0.0.1 and ::1). */
  servers: Server[];
  resources: ResourceDefinition[];
  store: MemoryStore;
  license: LicenseStatus;
  /** Writes pending `--persist` changes to disk now (no-op without persistence). */
  flush(): void;
  /** Stops all servers, then flushes and detaches persistence. Safe to call twice. */
  close(): Promise<void>;
}

/** Thrown when a Pro option is used without a valid license. */
export class ProFeatureError extends Error {}

/** Names of the Pro options that were requested, for error messages. */
export function requestedProFeatures(options: Pick<MockServerOptions, 'persist' | 'auth' | 'seed'>): string[] {
  const features: string[] = [];
  if (options.persist) features.push('--persist');
  if (options.auth) features.push('--auth');
  if (options.seed) features.push('--seed');
  return features;
}

export async function startMockServer(options: MockServerOptions): Promise<RunningMockServer> {
  const { port = 4000, host = 'localhost', count = 10, delay = 0 } = options;

  // Check the license only when it matters: a Pro flag is used, or a key was given.
  const proFeatures = requestedProFeatures(options);
  let license: LicenseStatus = { valid: false, source: 'none' };
  if (options.licenseKey || proFeatures.length > 0) {
    license = await verifyLicense(options.licenseKey, options.licenseOptions);
  }
  if (proFeatures.length > 0 && !license.valid) {
    throw new ProFeatureError(
      PRO_LAUNCHED
        ? `${proFeatures.join(', ')} ${proFeatures.length > 1 ? 'are' : 'is a'} Mockhttpkit Pro feature${proFeatures.length > 1 ? 's' : ''}. ` +
            `${license.reason ?? 'A valid license key is required'}.\n` +
            `Pass --license <key> or set MOCKHTTPKIT_LICENSE. Remove the flag to keep using the free tier.`
        : // Free-only release: no mention of tiers or licenses (see launch.ts).
          `${proFeatures.join(', ')} ${proFeatures.length > 1 ? 'are' : 'is'} not available in this release.`,
    );
  }

  const resources = await loadSchemaFile(options.schema);
  const store = new MemoryStore();

  const dataFile = options.persist
    ? path.resolve(typeof options.persist === 'string' ? options.persist : DEFAULT_DATA_FILE)
    : undefined;
  const persisted = dataFile ? loadPersisted(dataFile, resources) : undefined;
  const seed = options.seed ? loadSeedFile(path.resolve(options.seed), resources) : undefined;

  if (persisted) store.restoreLastIds(persisted.lastIds);
  populateStore(store, resources, { count, faker: options.faker, seed, persisted: persisted?.snapshot });
  const persistence = dataFile ? attachPersistence(store, dataFile, { loaded: persisted }) : undefined;

  const app = createApp(resources, store, { delay, auth: options.auth });
  let servers: Server[];
  try {
    servers = await listenAll(app, port, host);
  } catch (err) {
    persistence?.detach();
    throw err;
  }

  const address = servers[0].address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${host.includes(':') ? `[${host}]` : host}:${actualPort}`,
    server: servers[0],
    servers,
    resources,
    store,
    license,
    flush: () => persistence?.flush(),
    close: () =>
      (closing ??= Promise.all(servers.map(closeServer)).then(
        () => {
          persistence?.flush();
          persistence?.detach();
        },
        (err) => {
          persistence?.flush();
          persistence?.detach();
          throw err;
        },
      )),
  };
}

function listen(app: RequestListener, port: number, host: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(app);
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

/**
 * Binds the app. `localhost` resolves to ::1 only on many modern systems (and
 * to 127.0.0.1 only on others), so for the default host we listen on both
 * loopback addresses with the same port. Machines without IPv6 just skip ::1.
 */
async function listenAll(app: RequestListener, port: number, host: string): Promise<Server[]> {
  if (host !== 'localhost') return [await listen(app, port, host)];
  const v4 = await listen(app, port, '127.0.0.1');
  const address = v4.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  try {
    return [v4, await listen(app, actualPort, '::1')];
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') return [v4];
    await closeServer(v4);
    throw err;
  }
}

/** Stops listening and drops idle keep-alive sockets so shutdown never hangs. */
function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close((err) => (err ? reject(err) : resolve()));
    server.closeAllConnections?.();
  });
}
