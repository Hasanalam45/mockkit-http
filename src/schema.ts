/**
 * Loads a user's schema file and turns each exported Zod object schema into a
 * REST resource definition.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createJiti } from 'jiti';
import { type AnyZod, getChecks, getShape, innerObject, kindOf, unwrap } from './zod-introspect';

/** A REST resource derived from one exported Zod object schema. */
export interface ResourceDefinition {
  /** URL segment, e.g. `users` for `UserSchema`. */
  name: string;
  /** Original export name, e.g. `UserSchema`. */
  exportName: string;
  /**
   * The exported schema, used for validation. May be wrapped
   * (`z.object(...).refine(...)`, `.transform(...)`, `.pipe(...)`).
   */
  schema: AnyZod;
  /** The inner `z.object()` of `schema`, used for its shape (fields, id detection, generation). */
  objectSchema: AnyZod;
  /** Name of the primary-key field. Always `id`. */
  idField: 'id';
  /** Type of the id: numbers (parsed from URLs) or strings. */
  idKind: 'number' | 'string';
  /**
   * How new ids are made: `sequential` integers for numeric ids, random `uuid`s
   * for a plain `z.string()` (or no id field), otherwise generated from the id's
   * own `schema` (cuid, enum, uuid with extra checks, ...).
   */
  idGenerator: 'sequential' | 'uuid' | 'schema';
  /** The `id` field's schema, when declared. */
  idSchema?: AnyZod;
  /** Whether `id` is declared in the schema (if not, mockhttpkit adds it to records anyway). */
  idInSchema: boolean;
}

/**
 * Converts an export name into a plural, kebab-case URL segment.
 *   UserSchema -> users, BlogPost -> blog-posts, categorySchema -> categories
 */
export function resourceNameFromExport(exportName: string): string {
  const base = exportName.replace(/Schema$/i, '') || exportName;
  const kebab = base
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase();
  return pluralize(kebab);
}

/** Irregular or uncountable nouns (keys and values are both accepted as input). */
const IRREGULAR_PLURALS: Record<string, string> = {
  person: 'people',
  people: 'people',
  child: 'children',
  children: 'children',
  man: 'men',
  men: 'men',
  woman: 'women',
  women: 'women',
  datum: 'data',
  data: 'data',
  info: 'info',
  media: 'media',
  series: 'series',
  species: 'species',
};

/** Naive English pluralisation for the last word of a kebab-case name. */
export function pluralize(word: string): string {
  const cut = word.lastIndexOf('-') + 1;
  const head = word.slice(0, cut);
  const last = word.slice(cut);
  if (IRREGULAR_PLURALS[last]) return head + IRREGULAR_PLURALS[last];
  if (/us$/.test(last)) return `${word}es`; // status -> statuses, bus -> buses
  if (/(s|x|z|ch|sh)$/.test(word)) return word.endsWith('ss') || !word.endsWith('s') ? `${word}es` : word;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
}

/**
 * Builds resource definitions from a module's exports. Exports whose schema is
 * (possibly wrapped) `z.object()` become resources; other exports (helpers,
 * enums, primitives) are ignored.
 */
export function resourcesFromModule(mod: Record<string, unknown>): ResourceDefinition[] {
  const resources: ResourceDefinition[] = [];
  const seen = new Set<string>();
  for (const [exportName, value] of Object.entries(mod)) {
    // `default` would produce a meaningless /defaults route; `__esModule` is interop noise.
    if (exportName === 'default' || exportName === '__esModule') continue;
    const objectSchema = innerObject(value);
    if (!objectSchema) continue;

    const name = resourceNameFromExport(exportName);
    if (seen.has(name)) {
      throw new Error(`Two exports map to the same resource "/${name}" (second one: ${exportName}). Rename one of them.`);
    }
    seen.add(name);

    const idSchema: AnyZod | undefined = getShape(objectSchema).id;
    const idInner = idSchema ? unwrap(idSchema) : undefined;
    const idKind = idInner && kindOf(idInner) === 'number' ? 'number' : 'string';
    const plainString = !!idSchema && kindOf(idSchema) === 'string' && getChecks(idSchema).length === 0;
    const idGenerator = !idSchema || plainString ? 'uuid' : idKind === 'number' ? 'sequential' : 'schema';
    resources.push({
      name,
      exportName,
      schema: value,
      objectSchema,
      idField: 'id',
      idKind,
      idGenerator,
      idSchema,
      idInSchema: !!idSchema,
    });
  }
  return resources;
}

/**
 * Makes jiti / babel errors readable. Parse errors come through as
 * `ParseError: C:\: Unexpected token ...` with a stray drive-root prefix.
 */
export function cleanLoadError(message: string): string {
  return message
    .replace(/(^|\s)[A-Za-z]:\\:\s*/g, '$1')
    .replace(/(^|\s)\/:\s+/g, '$1')
    .replace(/\s*\n\s*/g, ' at ')
    .trim();
}

/**
 * Loads a `.ts`/`.js`/`.mjs`/`.cjs` schema file at runtime (TypeScript is
 * transpiled on the fly by jiti) and returns its resources.
 *
 * If the user's project doesn't have `zod` installed next to the schema file,
 * `import { z } from "zod"` is aliased to the copy bundled with mockhttpkit so that
 * quick one-off schemas work without a package.json.
 */
export async function loadSchemaFile(schemaPath: string): Promise<ResourceDefinition[]> {
  const absolute = path.resolve(schemaPath);
  if (!existsSync(absolute)) throw new Error(`Schema file not found: ${absolute}`);

  const localRequire = createRequire(import.meta.url);
  const alias: Record<string, string> = {};
  try {
    localRequire.resolve('zod', { paths: [path.dirname(absolute)] });
  } catch {
    alias.zod = path.dirname(localRequire.resolve('zod/package.json'));
  }

  const jiti = createJiti(absolute, { alias, moduleCache: false, fsCache: false, interopDefault: false });
  let mod: Record<string, unknown>;
  try {
    mod = (await jiti.import(absolute)) as Record<string, unknown>;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not load schema file ${absolute}: ${cleanLoadError(message)}`);
  }
  const resources = resourcesFromModule(mod);
  if (resources.length === 0) {
    throw new Error(
      `No Zod object schemas are exported from ${schemaPath}. Export at least one, e.g.\n` +
        `  export const UserSchema = z.object({ id: z.string(), name: z.string() })`,
    );
  }
  return resources;
}
