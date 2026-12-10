/**
 * Request-body validation against the resource's Zod schema.
 */
import type { ResourceDefinition } from './schema';
import type { Item, RecordId } from './store';
import { type AnyZod, getArrayElement, getDef, getShape, kindOf, unwrap } from './zod-introspect';

export type ValidationIssue = { path: string; message: string };

export type ValidationResult = { ok: true; item: Item } | { ok: false; issues: ValidationIssue[] };

/** A JSON-style object (not an array, Date, Map or Set). */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Map) && !(v instanceof Set)
  );
}

function passes(schema: AnyZod, value: unknown): boolean {
  try {
    return schema.safeParse(value).success;
  } catch {
    return false;
  }
}

/** Converts a JSON object key back into the map / record key type (numbers, bigints, ...). */
function reviveKey(keySchema: AnyZod, key: string): unknown {
  const kind = kindOf(unwrap(keySchema));
  if (kind === 'number' && /^-?\d+(\.\d+)?$/.test(key)) return Number(key);
  return keySchema ? reviveValue(keySchema, key) : key;
}

/**
 * JSON can't carry Dates, BigInts, Sets or Maps, so request bodies and the
 * persistence file hold them as ISO strings / numbers / decimal strings /
 * arrays / objects (see json.ts). This walks the schema alongside the value and
 * converts them back before validation. Values that don't fit are left alone
 * so Zod reports them normally.
 */
export function reviveValue(schema: AnyZod, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const inner = unwrap(schema);
  const def = getDef(inner);

  switch (kindOf(inner)) {
    case 'date':
      if (typeof value === 'string' || typeof value === 'number') {
        const d = new Date(value);
        return Number.isNaN(d.getTime()) ? value : d;
      }
      return value;
    case 'bigint':
      if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
      if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
      return value;
    case 'object': {
      if (!isPlainObject(value)) return value;
      const out: Record<string, unknown> = { ...value };
      for (const [key, fieldSchema] of Object.entries(getShape(inner))) {
        if (key in out) out[key] = reviveValue(fieldSchema, out[key]);
      }
      return out;
    }
    case 'array':
      return Array.isArray(value) ? value.map((v) => reviveValue(getArrayElement(inner), v)) : value;
    case 'set':
      return Array.isArray(value) ? new Set(value.map((v) => reviveValue(def.valueType, v))) : value;
    case 'map':
      if (Array.isArray(value) && value.every((e) => Array.isArray(e) && e.length === 2)) {
        return new Map(value.map(([k, v]) => [reviveValue(def.keyType, k), reviveValue(def.valueType, v)]));
      }
      if (isPlainObject(value)) {
        return new Map(Object.entries(value).map(([k, v]) => [reviveKey(def.keyType, k), reviveValue(def.valueType, v)]));
      }
      return value;
    case 'record':
      if (!isPlainObject(value)) return value;
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveValue(def.valueType, v)]));
    case 'tuple': {
      if (!Array.isArray(value)) return value;
      const items: AnyZod[] = def.items ?? [];
      return value.map((v, i) => {
        const itemSchema = items[i] ?? def.rest;
        return itemSchema ? reviveValue(itemSchema, v) : v;
      });
    }
    case 'intersection':
      return reviveValue(def.right, reviveValue(def.left, value));
    case 'union':
    case 'discriminatedunion': {
      // Keep the first option whose revived value it accepts.
      const opts = def.options;
      const list: AnyZod[] = Array.isArray(opts) ? opts : Array.from(opts?.values?.() ?? []);
      for (const option of list) {
        const revived = reviveValue(option, value);
        if (passes(option, revived)) return revived;
      }
      return value;
    }
    default:
      return value;
  }
}

/** @deprecated Use `reviveValue`, which also handles BigInt, Set, Map, unions, ... */
export const reviveDates = reviveValue;

function toIssues(error: { issues?: Array<{ path: PropertyKey[]; message: string }> } | undefined): ValidationIssue[] {
  return (error?.issues ?? []).map((i) => ({ path: i.path.map(String).join('.'), message: i.message }));
}

/**
 * Picks the record to store. Normally Zod's parsed output (unknown keys
 * stripped, defaults applied). But a type-changing `.transform()` produces
 * output the schema itself rejects, which would break later PATCHes and
 * reloads, so then the validated (revived) input is stored instead.
 */
function canonicalRecord(resource: ResourceDefinition, output: unknown, input: Record<string, unknown>) {
  if (isPlainObject(output) && passes(resource.schema, output)) return output;
  if (getDef(resource.objectSchema)?.unknownKeys === 'passthrough') return input;
  const shape = getShape(resource.objectSchema);
  return Object.fromEntries(Object.entries(input).filter(([key]) => key in shape));
}

/**
 * Validates `body` as a full record for `resource`, forcing the given `id`.
 * Any `id` in the body is ignored.
 */
export function validateItem(resource: ResourceDefinition, body: unknown, id: RecordId): ValidationResult {
  if (!isPlainObject(body)) {
    return { ok: false, issues: [{ path: '', message: 'Request body must be a JSON object' }] };
  }
  const { id: _ignored, ...fields } = body;
  // Schemas without an `id` field are validated without it (a `.strict()`
  // object would reject it); records always get their id afterwards.
  const input = reviveValue(resource.schema, resource.idInSchema ? { ...fields, id } : fields) as Record<string, unknown>;
  const result = resource.schema.safeParse(input);
  if (!result.success) return { ok: false, issues: toIssues(result.error) };
  return { ok: true, item: { ...canonicalRecord(resource, result.data, input), id } };
}
