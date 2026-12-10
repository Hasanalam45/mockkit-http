/**
 * Express app factory: generates CRUD routes for every resource.
 *
 * Routes per resource (e.g. `users`):
 *   GET    /users          list (supports ?_limit, ?_offset and ?field=value filters)
 *   GET    /users/:id      fetch one
 *   POST   /users          create (validated against the Zod schema)
 *   PUT    /users/:id      replace (validated)
 *   PATCH  /users/:id      partial update (merged, then validated)
 *   DELETE /users/:id      remove
 * Plus `GET /` which lists all resources and their routes.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { newId } from './data';
import { jsonReplacer } from './json';
import type { ResourceDefinition } from './schema';
import type { MemoryStore, RecordId } from './store';
import { isPlainObject, type ValidationIssue, validateItem } from './validate';

/** Pro: require a header on every request to simulate an authenticated API. */
export interface AuthSimulation {
  /** Header to check, case-insensitive. Default `authorization`. */
  header: string;
  /**
   * Expected value. If omitted, any non-empty value is accepted. For the
   * `authorization` header both `Bearer <token>` and `<token>` are accepted.
   */
  token?: string;
}

export interface AppOptions {
  /** Artificial latency added to every request, in ms. */
  delay?: number;
  /** Pro: auth-header requirement simulation. */
  auth?: AuthSimulation;
}

export interface RouteInfo {
  method: string;
  path: string;
}

/** Lists the routes that `createApp` will register for the given resources. */
export function describeRoutes(resources: ResourceDefinition[]): RouteInfo[] {
  return resources.flatMap((r) => [
    { method: 'GET', path: `/${r.name}` },
    { method: 'GET', path: `/${r.name}/:id` },
    { method: 'POST', path: `/${r.name}` },
    { method: 'PUT', path: `/${r.name}/:id` },
    { method: 'PATCH', path: `/${r.name}/:id` },
    { method: 'DELETE', path: `/${r.name}/:id` },
  ]);
}

/**
 * Converts a URL `:id` into the resource's id type. Only plain decimal numbers
 * count as numeric (`0x1`, ` 1`, `1e0` stay strings and simply 404).
 */
function parseId(resource: ResourceDefinition, raw: string): RecordId {
  if (resource.idKind === 'number' && /^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

/** Checks a client-supplied `id` on POST. Returns an error message, or undefined if acceptable. */
function checkRequestedId(resource: ResourceDefinition, id: unknown): string | undefined {
  const finiteNumber = typeof id === 'number' && Number.isFinite(id);
  const nonEmptyString = typeof id === 'string' && id.length > 0;
  if (!resource.idInSchema) return finiteNumber || nonEmptyString ? undefined : 'Expected a non-empty string or a number';
  if (resource.idKind === 'number') return finiteNumber ? undefined : 'Expected a number';
  return nonEmptyString ? undefined : 'Expected a non-empty string';
}

/** A query parameter that is a single finite number, else undefined (ignored). */
function singleNumber(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** How a stored value is compared against a `?field=value` filter. */
function filterText(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function invalid(res: Response, issues: ValidationIssue[]) {
  res.status(400).json({ error: 'Validation failed', issues });
}

const NOT_AN_OBJECT: ValidationIssue[] = [{ path: '', message: 'Request body must be a JSON object' }];

export function createApp(resources: ResourceDefinition[], store: MemoryStore, options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  // BigInt, Set and Map values (z.bigint(), z.set(), z.map()) have no JSON form by default.
  app.set('json replacer', jsonReplacer);

  // Permissive CORS so front-end dev servers on other ports can call the mock.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin ?? '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? '*');
    res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count');
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });

  if (options.delay && options.delay > 0) {
    const delay = options.delay;
    app.use((_req, _res, next) => void setTimeout(next, delay));
  }

  // Auth runs before body parsing, like a real API: unauthenticated requests
  // get a 401 even when their body is malformed or huge.
  if (options.auth) app.use(authMiddleware(options.auth));
  app.use(express.json({ limit: '5mb' }));

  app.get('/', (_req, res) => {
    res.json({
      name: 'mockhttpkit',
      resources: resources.map((r) => ({ name: r.name, schema: r.exportName, count: store.list(r.name).length })),
      routes: describeRoutes(resources),
    });
  });

  for (const resource of resources) {
    const base = `/${resource.name}`;

    app.get(base, (req, res) => {
      let items = store.list(resource.name);
      // Equality filters: ?role=admin&active=true. Repeating a key ORs: ?role=admin&role=editor
      for (const [key, raw] of Object.entries(req.query)) {
        if (key.startsWith('_')) continue;
        const wanted = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === 'string');
        if (wanted.length === 0) continue;
        items = items.filter((item) => item[key] !== undefined && wanted.includes(filterText(item[key])));
      }
      res.setHeader('X-Total-Count', String(items.length));
      // Malformed, repeated or empty _limit / _offset are ignored rather than returning [].
      const offset = Math.max(0, Math.floor(singleNumber(req.query._offset) ?? 0));
      const limitValue = singleNumber(req.query._limit);
      const limit = limitValue !== undefined ? Math.max(0, Math.floor(limitValue)) : undefined;
      res.json(items.slice(offset, limit !== undefined ? offset + limit : undefined));
    });

    app.get(`${base}/:id`, (req, res) => {
      const item = store.get(resource.name, parseId(resource, req.params.id));
      if (!item) return void notFound(res, resource, req.params.id);
      res.json(item);
    });

    app.post(base, (req, res) => {
      if (!isPlainObject(req.body)) return void invalid(res, NOT_AN_OBJECT);
      const requestedId = req.body.id;
      if (requestedId !== undefined) {
        // Validate the id before the 409 lookup so an object / empty id is a 400.
        const problem = checkRequestedId(resource, requestedId);
        if (problem) return void invalid(res, [{ path: 'id', message: problem }]);
        if (store.get(resource.name, requestedId as RecordId)) {
          return void res.status(409).json({ error: `${resource.name} with id ${requestedId} already exists` });
        }
      }
      const id = (requestedId as RecordId | undefined) ?? newId(resource, store);
      const result = validateItem(resource, req.body, id);
      if (!result.ok) return void invalid(res, result.issues);
      res.status(201).json(store.upsert(resource.name, result.item));
    });

    app.put(`${base}/:id`, (req, res) => {
      const id = parseId(resource, req.params.id);
      if (!store.get(resource.name, id)) return void notFound(res, resource, req.params.id);
      if (!isPlainObject(req.body)) return void invalid(res, NOT_AN_OBJECT);
      const result = validateItem(resource, req.body, id);
      if (!result.ok) return void invalid(res, result.issues);
      res.json(store.upsert(resource.name, result.item));
    });

    app.patch(`${base}/:id`, (req, res) => {
      const id = parseId(resource, req.params.id);
      const existing = store.get(resource.name, id);
      if (!existing) return void notFound(res, resource, req.params.id);
      // Spreading an array would silently merge its indexes in as keys.
      if (!isPlainObject(req.body)) return void invalid(res, NOT_AN_OBJECT);
      const result = validateItem(resource, { ...existing, ...req.body }, id);
      if (!result.ok) return void invalid(res, result.issues);
      res.json(store.upsert(resource.name, result.item));
    });

    app.delete(`${base}/:id`, (req, res) => {
      const removed = store.remove(resource.name, parseId(resource, req.params.id));
      if (!removed) return void notFound(res, resource, req.params.id);
      res.status(204).end();
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: `No route for ${req.method} ${req.path}`, resources: resources.map((r) => `/${r.name}`) });
  });

  // Malformed JSON bodies and any unexpected errors.
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Invalid JSON body' });
    res.status(err.status ?? 500).json({ error: err.message });
  });

  return app;
}

function notFound(res: Response, resource: ResourceDefinition, id: string) {
  res.status(404).json({ error: `${resource.name} with id ${id} not found` });
}

function authMiddleware(auth: AuthSimulation) {
  const header = auth.header.toLowerCase();
  // For the authorization header "Bearer x" and "x" are equivalent on both
  // sides, so a configured token of "Bearer abc" is satisfiable.
  const bare = (value: string) => (header === 'authorization' ? value.replace(/^Bearer\s+/i, '') : value);
  const expected = auth.token !== undefined ? bare(auth.token) : undefined;
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS') return next();
    const value = req.headers[header];
    const provided = Array.isArray(value) ? value[0] : value;
    if (!provided) {
      return void res.status(401).json({ error: `Missing ${auth.header} header` });
    }
    if (expected !== undefined && bare(provided) !== expected) {
      return void res.status(401).json({ error: `Invalid ${auth.header} header` });
    }
    next();
  };
}
