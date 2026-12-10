/**
 * Builds the initial contents of the store for every resource, from (in order
 * of precedence): persisted data (Pro), a seed JSON file (Pro), or faker.
 */
import { readFileSync } from 'node:fs';
import type { Faker } from '@faker-js/faker';
import { generateObject, generateValue } from './generate';
import type { ResourceDefinition } from './schema';
import { type Item, MemoryStore, type RecordId, type StoreSnapshot } from './store';
import { isPlainObject, type ValidationIssue, validateItem } from './validate';

/** Reserved top-level key in data files for mockhttpkit's own metadata (id high-water marks). */
export const META_KEY = '_mockhttpkit';

/**
 * Makes a new, unused id for a record of `resource`: sequential integers,
 * random UUIDs, or — for constrained id schemas (cuid, enum, ...) — values
 * generated from the id's own schema.
 */
export function newId(resource: ResourceDefinition, store: MemoryStore, faker?: Faker): RecordId {
  if (resource.idGenerator === 'sequential') return store.nextId(resource.name, 'number');
  if (resource.idGenerator === 'uuid' || !resource.idSchema) return store.nextId(resource.name, 'string');
  for (let attempt = 0; attempt < 50; attempt++) {
    const id = generateValue(resource.idSchema, 'id', { faker });
    if (
      (typeof id === 'string' || typeof id === 'number') &&
      resource.idSchema.safeParse(id).success &&
      !store.get(resource.name, id)
    ) {
      return id;
    }
  }
  throw new Error(
    `Could not generate a new unique id for /${resource.name} from its "id" schema after 50 attempts ` +
      `(its allowed values may be used up). Use a wider id schema such as z.string() or z.number().int().`,
  );
}

/**
 * Generates `count` fake records for a resource. Each record is normalised the
 * same way as a POST body. A record that fails its schema (refinements, regexes,
 * ...) is regenerated up to 10 times; if it still fails it is kept, and one
 * warning per field names what mockhttpkit couldn't satisfy.
 */
export function generateItems(resource: ResourceDefinition, count: number, faker?: Faker): Item[] {
  const scratch = new MemoryStore();
  const warned = new Set<string>();
  for (let i = 0; i < count; i++) {
    const id = newId(resource, scratch, faker);
    let item: Item | undefined;
    let last = { id } as Item;
    let issues: ValidationIssue[] = [];
    for (let attempt = 0; attempt < 10 && !item; attempt++) {
      last = { ...generateObject(resource.objectSchema, { faker }), id };
      const result = validateItem(resource, last, id);
      if (result.ok) item = result.item;
      else issues = result.issues;
    }
    if (!item) {
      item = last;
      for (const issue of issues) {
        const field = issue.path || '(root)';
        if (warned.has(field)) continue;
        warned.add(field);
        console.warn(
          `[mockhttpkit] Could not generate a valid value for ${resource.name} field "${field}" (${issue.message}); ` +
            `some generated records will not pass the schema. Use --seed to provide real data.`,
        );
      }
    }
    scratch.upsert(resource.name, item);
  }
  return scratch.list(resource.name);
}

/**
 * Reads and validates a seed file. Keys may be either the resource name
 * (`"users"`) or the export name (`"UserSchema"`); values are arrays of records.
 * Records without an `id` get one assigned. Throws with a readable message on
 * invalid JSON or records that fail schema validation.
 */
export function loadSeedFile(filePath: string, resources: ResourceDefinition[]): StoreSnapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`Could not read seed file ${filePath}: ${(err as Error).message}`);
  }
  if (!isPlainObject(raw)) {
    throw new Error(`Seed file ${filePath} must contain a JSON object like { "users": [ ... ] }`);
  }
  return normalizeSnapshot(raw, resources, `seed file ${filePath}`);
}

/** Validates a `{ resource: items[] }` object against the resources' schemas. */
export function normalizeSnapshot(
  raw: Record<string, unknown>,
  resources: ResourceDefinition[],
  sourceLabel: string,
): StoreSnapshot {
  const out: StoreSnapshot = {};
  // resource name -> the key that filled it, to flag `users` + `UserSchema` clashes.
  const filledBy = new Map<string, string>();
  for (const [key, value] of Object.entries(raw)) {
    if (key === META_KEY) continue;
    const resource = resources.find((r) => r.name === key || r.exportName === key);
    if (!resource) {
      console.warn(`[mockhttpkit] Ignoring "${key}" in ${sourceLabel}: no matching schema export.`);
      continue;
    }
    if (!Array.isArray(value)) throw new Error(`"${key}" in ${sourceLabel} must be an array`);
    const previousKey = filledBy.get(resource.name);
    if (previousKey !== undefined) {
      console.warn(
        `[mockhttpkit] Both "${previousKey}" and "${key}" in ${sourceLabel} target /${resource.name}; ` +
          `using "${key}" (the later key wins).`,
      );
    }
    filledBy.set(resource.name, key);

    const store = new MemoryStore();
    const firstIndex = new Map<string, number>();
    for (const [index, record] of value.entries()) {
      if (!isPlainObject(record)) throw new Error(`Invalid record ${key}[${index}] in ${sourceLabel}: must be a JSON object`);
      const existingId = record.id;
      if (existingId !== undefined && typeof existingId !== 'string' && typeof existingId !== 'number') {
        throw new Error(`Invalid record ${key}[${index}] in ${sourceLabel}: id: must be a string or number`);
      }
      const id = existingId ?? newId(resource, store);
      const result = validateItem(resource, record, id);
      if (!result.ok) {
        const details = result.issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; ');
        throw new Error(`Invalid record ${key}[${index}] in ${sourceLabel}: ${details}`);
      }
      const earlier = firstIndex.get(String(id));
      if (earlier !== undefined) {
        console.warn(
          `[mockhttpkit] Duplicate id ${JSON.stringify(id)} in "${key}" of ${sourceLabel} ` +
            `(records ${earlier} and ${index}); the later record wins.`,
        );
      } else {
        firstIndex.set(String(id), index);
      }
      store.upsert(resource.name, result.item);
    }
    out[resource.name] = store.list(resource.name);
  }
  return out;
}

export interface InitialDataOptions {
  count: number;
  faker?: Faker;
  /** Pro: records loaded from a seed file. */
  seed?: StoreSnapshot;
  /** Pro: records restored from the persistence file (highest precedence). */
  persisted?: StoreSnapshot;
}

/** Fills a store with initial data for every resource. */
export function populateStore(store: MemoryStore, resources: ResourceDefinition[], options: InitialDataOptions): void {
  for (const resource of resources) {
    const items =
      options.persisted?.[resource.name] ??
      options.seed?.[resource.name] ??
      generateItems(resource, options.count, options.faker);
    store.setCollection(resource.name, items);
  }
}
