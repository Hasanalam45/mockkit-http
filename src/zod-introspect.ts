/**
 * Minimal, version-tolerant introspection helpers for Zod schemas.
 *
 * Why not just `instanceof z.ZodString`? The user's schema file imports Zod from
 * *their* node_modules, which is a different module instance from the one bundled
 * with mockhttpkit, so `instanceof` checks would fail. Instead we read the schema's
 * internal definition object (`_def`), which is stable across instances.
 *
 * Zod 3 is the primary target (`_def.typeName === "ZodString"` etc.). Zod 4 is
 * supported on a best-effort basis (`_zod.def.type === "string"` etc.).
 */

/** A Zod schema, typed loosely because it may come from a foreign Zod instance. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyZod = any;

/** Returns the internal definition object for a schema (Zod 3 or Zod 4). */
export function getDef(schema: AnyZod): AnyZod {
  return schema?._zod?.def ?? schema?._def;
}

/**
 * Normalised, lowercase kind of a schema, e.g. "string", "object", "optional",
 * "nativeenum", "effects", "pipe". Returns "unknown" for non-Zod values.
 */
export function kindOf(schema: AnyZod): string {
  const def = getDef(schema);
  if (!def) return 'unknown';
  if (typeof def.typeName === 'string') return def.typeName.replace(/^Zod/, '').toLowerCase();
  if (typeof def.type === 'string') return def.type.toLowerCase();
  return 'unknown';
}

/** True if the value looks like a Zod schema (from any Zod instance / version). */
export function isZodSchema(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as AnyZod).safeParse === 'function' &&
    !!getDef(value)
  );
}

/** True if the value is a Zod object schema — the only kind that becomes a REST resource. */
export function isZodObject(value: unknown): boolean {
  return isZodSchema(value) && kindOf(value) === 'object';
}

/** Returns the `{ key: schema }` shape of an object schema. */
export function getShape(schema: AnyZod): Record<string, AnyZod> {
  if (schema?.shape && typeof schema.shape === 'object') return schema.shape;
  const def = getDef(schema);
  const shape = typeof def?.shape === 'function' ? def.shape() : def?.shape;
  return shape ?? {};
}

/**
 * Strips "wrapper" schemas that do not change the generated value's type
 * (optional, nullable, default, effects/refine, branded, readonly, catch, lazy,
 * pipelines) and returns the innermost meaningful schema.
 */
export function unwrap(schema: AnyZod): AnyZod {
  let current = schema;
  // Guard against pathological self-referencing lazies.
  for (let i = 0; i < 20; i++) {
    const def = getDef(current);
    switch (kindOf(current)) {
      case 'optional':
      case 'nullable':
      case 'default':
      case 'prefault':
      case 'readonly':
      case 'catch':
      case 'nonoptional':
        current = def.innerType;
        break;
      case 'branded':
        current = def.type;
        break;
      case 'effects':
        current = def.schema;
        break;
      case 'pipeline':
      case 'pipe':
        current = def.in;
        break;
      case 'lazy':
        current = typeof def.getter === 'function' ? def.getter() : current;
        if (kindOf(current) === 'lazy') return current;
        break;
      default:
        return current;
    }
  }
  return current;
}

/** Element schema of an array schema. */
export function getArrayElement(schema: AnyZod): AnyZod {
  const def = getDef(schema);
  // Zod 4 uses `element`; Zod 3 uses `type` (in Zod 4 `type` is the string "array").
  return def?.element ?? (typeof def?.type === 'object' ? def.type : undefined);
}

/** Allowed values of an enum / native enum schema. */
export function getEnumValues(schema: AnyZod): unknown[] {
  const def = getDef(schema);
  if (Array.isArray(def?.values)) return def.values;
  const source = def?.entries ?? def?.values;
  if (source && typeof source === 'object') {
    const values = Object.values(source);
    // TS numeric enums contain reverse mappings (name -> number AND number -> name).
    const numeric = values.filter((v) => typeof v === 'number');
    return numeric.length > 0 ? numeric : values;
  }
  return [];
}

/** Value of a literal schema. */
export function getLiteralValue(schema: AnyZod): unknown {
  const def = getDef(schema);
  if ('value' in (def ?? {})) return def.value;
  if (Array.isArray(def?.values)) return def.values[0];
  return undefined;
}

/** A normalised view of a schema's validation checks (min/max/int/email/...). */
export interface NormalizedCheck {
  kind: string;
  /** Numeric argument (lengths, bounds, multipleOf; date bounds as epoch ms). */
  value?: number;
  /** String argument (startsWith / endsWith / includes). */
  text?: string;
  /** For min/max: false when the bound itself is excluded (e.g. .positive()). */
  inclusive?: boolean;
  /** For ip / cidr: "v4" or "v6" when restricted. */
  version?: string;
}

/** Returns validation checks in a normalised `{ kind, value }` form. */
export function getChecks(schema: AnyZod): NormalizedCheck[] {
  const def = getDef(schema);
  const out: NormalizedCheck[] = [];
  // Zod 4 exposes string formats directly, e.g. z.email() -> def.format === "email".
  if (typeof def?.format === 'string') out.push({ kind: def.format });
  // Zod 3 keeps array/set size limits on the def itself rather than in `checks`.
  if (def?.exactLength?.value !== undefined) out.push({ kind: 'length', value: def.exactLength.value });
  if (def?.minLength?.value !== undefined) out.push({ kind: 'min', value: def.minLength.value });
  if (def?.maxLength?.value !== undefined) out.push({ kind: 'max', value: def.maxLength.value });
  if (def?.minSize?.value !== undefined) out.push({ kind: 'min', value: def.minSize.value });
  if (def?.maxSize?.value !== undefined) out.push({ kind: 'max', value: def.maxSize.value });
  for (const check of def?.checks ?? []) {
    if (typeof check?.kind === 'string') {
      // Zod 3: { kind: "min", value: 3 } / { kind: "email" } / { kind: "startsWith", value: "x" }
      const v = check.value;
      out.push({
        kind: check.kind,
        value: typeof v === 'number' ? v : undefined,
        text: typeof v === 'string' ? v : undefined,
        inclusive: check.inclusive,
        version: check.version,
      });
      continue;
    }
    // Zod 4: check objects carry their definition under `_zod.def`.
    const cdef = check?._zod?.def;
    if (!cdef) continue;
    if (cdef.check === 'string_format') {
      if (cdef.format === 'starts_with') out.push({ kind: 'startsWith', text: cdef.prefix });
      else if (cdef.format === 'ends_with') out.push({ kind: 'endsWith', text: cdef.suffix });
      else if (cdef.format === 'includes') out.push({ kind: 'includes', text: cdef.includes });
      else out.push({ kind: cdef.format });
    } else if (cdef.check === 'greater_than') out.push({ kind: 'min', value: Number(cdef.value), inclusive: cdef.inclusive });
    else if (cdef.check === 'less_than') out.push({ kind: 'max', value: Number(cdef.value), inclusive: cdef.inclusive });
    else if (cdef.check === 'min_length' || cdef.check === 'min_size') out.push({ kind: 'min', value: cdef.minimum });
    else if (cdef.check === 'max_length' || cdef.check === 'max_size') out.push({ kind: 'max', value: cdef.maximum });
    else if (cdef.check === 'length_equals' || cdef.check === 'size_equals') {
      out.push({ kind: 'length', value: cdef.length ?? cdef.size });
    } else if (cdef.check === 'multiple_of') out.push({ kind: 'multipleOf', value: Number(cdef.value) });
    else if (cdef.check === 'number_format') out.push({ kind: 'int' });
  }
  return out;
}

/**
 * Peels wrappers (refine/transform effects, pipe input, branded, readonly, ...)
 * off an exported schema and returns the inner object schema, or undefined when
 * the export isn't object-like. Lets `z.object(...).refine(...)` become a resource.
 */
export function innerObject(schema: AnyZod): AnyZod | undefined {
  if (!isZodSchema(schema)) return undefined;
  const inner = unwrap(schema);
  return kindOf(inner) === 'object' ? inner : undefined;
}

/**
 * Whether a wrapper around `schema` lets the value be omitted / null. Used to
 * cut recursion short without producing an invalid value.
 */
export function wrapperFlags(schema: AnyZod): { optional: boolean; nullable: boolean } {
  const flags = { optional: false, nullable: false };
  let current = schema;
  for (let i = 0; i < 20; i++) {
    const kind = kindOf(current);
    const def = getDef(current);
    if (kind === 'optional' || kind === 'default') flags.optional = true; // undefined -> default applies
    else if (kind === 'nullable') flags.nullable = true;
    else if (kind !== 'default' && kind !== 'readonly' && kind !== 'branded' && kind !== 'effects') break;
    current = kind === 'branded' ? def.type : kind === 'effects' ? def.schema : def.innerType;
    if (!current) break;
  }
  return flags;
}
