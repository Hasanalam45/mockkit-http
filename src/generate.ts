/**
 * Fake-data generation: turns a Zod schema into realistic sample values.
 *
 * Strategy, per field:
 *   1. Unwrap wrappers (optional, default, refine, ...) to find the real type.
 *   2. If the field *name* matches a known pattern ("email", "firstName",
 *      "createdAt", "price", ...) and that pattern can produce the field's type,
 *      use the matching faker method.
 *   3. Otherwise fall back to a sensible generator for the Zod type itself,
 *      honouring common checks (email/url/uuid formats, min/max, int).
 */
import { faker as defaultFaker, type Faker } from '@faker-js/faker';
import {
  type AnyZod,
  getArrayElement,
  getChecks,
  getDef,
  getEnumValues,
  getLiteralValue,
  getShape,
  kindOf,
  type NormalizedCheck,
  unwrap,
  wrapperFlags,
} from './zod-introspect';

export interface GenerateOptions {
  /** Faker instance to use (inject a seeded one for deterministic output). */
  faker?: Faker;
}

type Kind = 'string' | 'number' | 'date' | 'boolean';

/** A field-name heuristic: when `test` matches the field name, use these generators. */
interface NameRule {
  test: RegExp;
  string?: (f: Faker) => string;
  number?: (f: Faker) => number;
  date?: (f: Faker) => Date;
  boolean?: (f: Faker) => boolean;
}

/**
 * Field-name heuristics, checked in order against the field name lower-cased
 * with separators removed (so `first_name`, `firstName` and `FirstName` all
 * become `firstname`). More specific rules come first.
 */
const NAME_RULES: NameRule[] = [
  { test: /^(uuid|guid)$/, string: (f) => f.string.uuid() },
  { test: /email/, string: (f) => f.internet.email().toLowerCase() },
  { test: /^(firstname|givenname|forename)$/, string: (f) => f.person.firstName() },
  { test: /^(lastname|surname|familyname)$/, string: (f) => f.person.lastName() },
  { test: /^(middlename)$/, string: (f) => f.person.middleName() },
  { test: /^(username|login|handle|nickname|screenname)$/, string: (f) => f.internet.username() },
  {
    test: /^(name|fullname|displayname|author|authorname|owner|customer|contactname)$/,
    string: (f) => f.person.fullName(),
  },
  { test: /^(jobtitle|position|role|occupation)$/, string: (f) => f.person.jobTitle() },
  { test: /^(gender|sex)$/, string: (f) => f.person.sex() },
  { test: /(avatar|profileimage|profilepic)/, string: (f) => f.image.avatar() },
  { test: /(image|photo|picture|thumbnail|cover|banner)/, string: (f) => f.image.url() },
  { test: /(url|website|homepage|link|href)/, string: (f) => f.internet.url() },
  { test: /(phone|mobile|cell|tel|fax)/, string: (f) => f.phone.number() },
  { test: /^(street|streetaddress|address|address1|addressline1)$/, string: (f) => f.location.streetAddress() },
  { test: /^(city|town)$/, string: (f) => f.location.city() },
  { test: /^(state|province|region)$/, string: (f) => f.location.state() },
  { test: /^(country|countryname)$/, string: (f) => f.location.country() },
  { test: /^(countrycode)$/, string: (f) => f.location.countryCode() },
  { test: /^(zip|zipcode|postcode|postalcode)$/, string: (f) => f.location.zipCode() },
  { test: /^(lat|latitude)$/, number: (f) => f.location.latitude(), string: (f) => String(f.location.latitude()) },
  { test: /^(lng|lon|long|longitude)$/, number: (f) => f.location.longitude(), string: (f) => String(f.location.longitude()) },
  { test: /(company|organization|organisation|employer|brand)/, string: (f) => f.company.name() },
  { test: /(product|productname|item)$/, string: (f) => f.commerce.productName() },
  { test: /^(category|department)$/, string: (f) => f.commerce.department() },
  {
    test: /(price|amount|cost|total|subtotal|balance|salary|fee)/,
    number: (f) => Number(f.commerce.price({ min: 1, max: 1000 })),
    string: (f) => f.commerce.price({ min: 1, max: 1000 }),
  },
  { test: /^(currency|currencycode)$/, string: (f) => f.finance.currencyCode() },
  { test: /(iban)/, string: (f) => f.finance.iban() },
  { test: /(color|colour)/, string: (f) => f.color.human() },
  { test: /^(hex|hexcolor)$/, string: (f) => f.color.rgb() },
  { test: /(password|passwd|secret)/, string: (f) => f.internet.password() },
  { test: /(token|apikey|accesskey)/, string: (f) => f.string.alphanumeric(32) },
  { test: /^(ip|ipaddress|ipv4)$/, string: (f) => f.internet.ipv4() },
  { test: /^(ipv6)$/, string: (f) => f.internet.ipv6() },
  { test: /^(mac|macaddress)$/, string: (f) => f.internet.mac() },
  { test: /(useragent)/, string: (f) => f.internet.userAgent() },
  { test: /^(domain|hostname|host)$/, string: (f) => f.internet.domainName() },
  { test: /^(slug)$/, string: (f) => f.lorem.slug() },
  { test: /^(title|headline|subject|heading)$/, string: (f) => capitalize(f.lorem.words({ min: 2, max: 5 })) },
  { test: /(description|summary|about|excerpt|bio|biography)/, string: (f) => f.lorem.sentences(2) },
  { test: /^(content|body|text|article|details|notes?)$/, string: (f) => f.lorem.paragraphs(2) },
  { test: /(comment|message|caption|review|feedback)/, string: (f) => f.lorem.sentence() },
  { test: /^(tag|tags|keyword|keywords|label|labels)$/, string: (f) => f.word.noun() },
  { test: /^(word)$/, string: (f) => f.word.sample() },
  { test: /^(language|locale|lang)$/, string: (f) => f.location.language().alpha2 },
  { test: /^(timezone|tz)$/, string: (f) => f.location.timeZone() },
  { test: /^(filename|file)$/, string: (f) => f.system.fileName() },
  { test: /^(mimetype|contenttype)$/, string: (f) => f.system.mimeType() },
  { test: /^(version|semver)$/, string: (f) => f.system.semver() },
  { test: /^(age)$/, number: (f) => f.number.int({ min: 18, max: 90 }) },
  { test: /^(year)$/, number: (f) => f.number.int({ min: 1990, max: new Date().getFullYear() }) },
  { test: /(rating|score|stars)$/, number: (f) => f.number.float({ min: 1, max: 5, fractionDigits: 1 }) },
  {
    test: /(count|quantity|qty|stock|inventory|views|likes|followers)$/,
    number: (f) => f.number.int({ min: 0, max: 500 }),
  },
  { test: /^(percent|percentage|progress)$/, number: (f) => f.number.int({ min: 0, max: 100 }) },
  { test: /^(birthday|birthdate|dob|dateofbirth)$/, date: (f) => f.date.birthdate(), string: (f) => f.date.birthdate().toISOString().slice(0, 10) },
  {
    test: /(createdat|created|publishedat|joinedat|registeredat|date|time|timestamp)$/,
    date: (f) => f.date.past(),
    string: (f) => f.date.past().toISOString(),
    number: (f) => f.date.past().getTime(),
  },
  { test: /(updatedat|modifiedat)$/, date: (f) => f.date.recent(), string: (f) => f.date.recent().toISOString() },
  { test: /^(is|has|can|should)/, boolean: (f) => f.datatype.boolean() },
  { test: /^(active|enabled|verified|published|completed|done|archived|deleted|visible)$/, boolean: (f) => f.datatype.boolean() },
];

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Normalises a field name for rule matching: `first_name` / `First-Name` -> `firstname`. */
export function normalizeFieldName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Finds a faker generator for a given field name and target kind, if any rule matches. */
export function fakerForField(fieldName: string, kind: Kind): ((f: Faker) => unknown) | undefined {
  // Case-sensitive suffix checks that normalisation would destroy:
  // `userId` / `user_id` -> identifier, `expiresAt` / `shipped_on` -> timestamp.
  if (/(^id$|[a-z0-9]Id$|_id$|[a-z0-9]ID$)/.test(fieldName)) {
    if (kind === 'string') return (f) => f.string.uuid();
    if (kind === 'number') return (f) => f.number.int({ min: 1, max: 1000 });
  }
  if (/([a-z0-9](At|On)$|_(at|on)$)/.test(fieldName)) {
    if (kind === 'date') return (f) => f.date.past();
    if (kind === 'string') return (f) => f.date.past().toISOString();
    if (kind === 'number') return (f) => f.date.past().getTime();
  }

  const normalized = normalizeFieldName(fieldName);
  for (const rule of NAME_RULES) {
    if (rule.test.test(normalized) && rule[kind]) return rule[kind];
  }
  return undefined;
}

/** `schema.safeParse(value).success`, tolerating schemas that throw (e.g. async refinements). */
function passes(schema: AnyZod, value: unknown): boolean {
  if (typeof schema?.safeParse !== 'function') return true;
  try {
    return schema.safeParse(value).success;
  } catch {
    return false;
  }
}

const VALUE_WRAPPERS = ['optional', 'nullable', 'default', 'prefault', 'readonly', 'catch', 'nonoptional'];

/** Finds a pipeline under value-preserving wrappers (optional, default, refine, ...). */
function findPipe(schema: AnyZod): AnyZod | undefined {
  let current = schema;
  for (let i = 0; i < 20 && current; i++) {
    const kind = kindOf(current);
    const def = getDef(current);
    if (kind === 'pipeline' || kind === 'pipe') return current;
    if (VALUE_WRAPPERS.includes(kind)) current = def.innerType;
    else if (kind === 'branded') current = def.type;
    else if (kind === 'effects') current = def.schema;
    else return undefined;
  }
  return undefined;
}

/**
 * Generates an input for `a.pipe(b)`: the `in` side alone may produce values
 * `b` rejects (e.g. `z.string().pipe(z.coerce.number())` needs a numeric
 * string), so fall back to generating for `out` and converting. Best effort.
 */
function generatePipeInput(pipe: AnyZod, fieldName: string, options: GenerateOptions, depth: number): unknown {
  const def = getDef(pipe);
  const inKind = kindOf(unwrap(def.in));
  let candidate: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    candidate = generateValue(def.in, fieldName, options, depth);
    if (passes(pipe, candidate)) return candidate;
    const out = generateValue(def.out, fieldName, options, depth);
    const converted =
      inKind === 'string' ? (out instanceof Date ? out.toISOString() : String(out)) : inKind === 'number' ? Number(out) : out;
    if (passes(pipe, converted)) return converted;
  }
  return candidate;
}

/**
 * Generates a single fake value for `schema`.
 * @param fieldName name of the object key this value belongs to (drives heuristics)
 */
export function generateValue(schema: AnyZod, fieldName = '', options: GenerateOptions = {}, depth = 0): unknown {
  const f = options.faker ?? defaultFaker;
  const outer = kindOf(schema);

  // Honour explicit defaults occasionally; mostly generate so data looks varied.
  if (outer === 'default' && f.number.int({ min: 0, max: 3 }) === 0) {
    const def = getDef(schema);
    const dv = typeof def.defaultValue === 'function' ? def.defaultValue() : def.defaultValue;
    if (dv !== undefined) return dv;
  }
  // Nullable fields are null ~10% of the time; optional fields are always present
  // so mock responses show the full shape.
  if (outer === 'nullable' && f.number.int({ min: 0, max: 9 }) === 0) return null;

  const pipe = findPipe(schema);
  if (pipe) return generatePipeInput(pipe, fieldName, options, depth);

  const inner = unwrap(schema);
  const kind = kindOf(inner);

  // Stop runaway recursion on deeply nested / recursive schemas. Prefer leaving
  // optional / nullable fields out so the parent object still validates.
  if (depth > 6 && ['object', 'array', 'lazy', 'record', 'set', 'map'].includes(kind)) {
    const flags = wrapperFlags(schema);
    if (flags.optional) return undefined;
    if (flags.nullable) return null;
    if (kind === 'array') return [];
    if (kind === 'set') return new Set();
    if (kind === 'map') return new Map();
    return kind === 'lazy' ? null : {};
  }

  switch (kind) {
    case 'string':
      return generateString(inner, fieldName, f);
    case 'number':
      return generateNumber(inner, fieldName, f);
    case 'bigint':
      return generateBigInt(inner, f);
    case 'boolean': {
      const byName = fakerForField(fieldName, 'boolean');
      return byName ? byName(f) : f.datatype.boolean();
    }
    case 'date':
      return generateDate(inner, fieldName, f);
    case 'enum':
    case 'nativeenum':
      return f.helpers.arrayElement(getEnumValues(inner));
    case 'literal':
      return getLiteralValue(inner);
    case 'object':
      return generateObject(inner, options, depth + 1);
    case 'array': {
      const { min, max } = sizeRange(getChecks(inner), 1, 3);
      const length = f.number.int({ min, max });
      // Singularise the field name so `tags: string[]` uses the "tag" heuristic.
      const itemName = fieldName.replace(/s$/, '');
      return Array.from({ length }, () => generateValue(getArrayElement(inner), itemName, options, depth + 1));
    }
    case 'set': {
      const def = getDef(inner);
      const { min, max } = sizeRange(getChecks(inner), 1, 3);
      const target = f.number.int({ min, max });
      const out = new Set<unknown>();
      // Small value domains (enums, booleans) can't always fill the set; don't loop forever.
      for (let i = 0; i < target * 10 && out.size < target; i++) {
        out.add(generateValue(def.valueType, fieldName, options, depth + 1));
      }
      return out;
    }
    case 'tuple':
      return (getDef(inner).items ?? []).map((item: AnyZod) => generateValue(item, fieldName, options, depth + 1));
    case 'union':
    case 'discriminatedunion': {
      const opts = getDef(inner).options;
      const list = Array.isArray(opts) ? opts : Array.from(opts?.values?.() ?? []);
      return list.length ? generateValue(f.helpers.arrayElement(list), fieldName, options, depth + 1) : null;
    }
    case 'intersection': {
      const def = getDef(inner);
      const left = generateValue(def.left, fieldName, options, depth + 1);
      const right = generateValue(def.right, fieldName, options, depth + 1);
      return isPlainObject(left) && isPlainObject(right) ? { ...left, ...right } : right;
    }
    case 'record': {
      const def = getDef(inner);
      const out: Record<string, unknown> = {};
      for (const key of generateKeys(def.keyType, options, depth)) {
        out[String(key)] = generateValue(def.valueType, '', options, depth + 1);
      }
      return out;
    }
    case 'map': {
      const def = getDef(inner);
      const out = new Map<unknown, unknown>();
      for (const key of generateKeys(def.keyType, options, depth)) {
        out.set(key, generateValue(def.valueType, '', options, depth + 1));
      }
      return out;
    }
    case 'null':
      return null;
    case 'undefined':
    case 'void':
    case 'never':
      return undefined;
    case 'nan':
      return NaN;
    default:
      // any / unknown / custom / anything we don't recognise.
      return f.word.sample();
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Map) && !(v instanceof Set) && !(v instanceof Date)
  );
}

/**
 * Keys for a record / map. Enum and literal key schemas use every allowed value
 * (Zod 4 requires all of them to be present); other key schemas are generated.
 */
function generateKeys(keySchema: AnyZod, options: GenerateOptions, depth: number): unknown[] {
  const f = options.faker ?? defaultFaker;
  const inner = unwrap(keySchema);
  const kind = kindOf(inner);
  if (kind === 'enum' || kind === 'nativeenum') return getEnumValues(inner);
  if (kind === 'literal') return [getLiteralValue(inner)];
  if (!keySchema || (kind === 'string' && getChecks(inner).length === 0)) return [f.word.noun(), f.word.noun()];
  return [generateValue(keySchema, '', options, depth + 1), generateValue(keySchema, '', options, depth + 1)];
}

/** Resolves array / set size limits into a [min, max] range, falling back to the defaults. */
function sizeRange(checks: NormalizedCheck[], defaultMin: number, defaultMax: number): { min: number; max: number } {
  const exact = checks.find((c) => c.kind === 'length')?.value;
  if (exact !== undefined) return { min: exact, max: exact };
  const minC = checks.find((c) => c.kind === 'min')?.value;
  const maxC = checks.find((c) => c.kind === 'max')?.value;
  const min = minC ?? Math.min(defaultMin, maxC ?? defaultMin);
  const max = maxC ?? Math.max(min, defaultMax);
  return { min, max: Math.max(min, max) };
}

function generateString(schema: AnyZod, fieldName: string, f: Faker): string {
  const checks = getChecks(schema);
  const has = (kind: string) => checks.some((c) => c.kind === kind);
  const find = (kind: string) => checks.find((c) => c.kind === kind);

  // Prefer the name heuristic (e.g. `avatar` -> avatar URL) when its output
  // satisfies the field's own constraints; otherwise fall through to formats.
  const byName = fakerForField(fieldName, 'string');
  if (byName) {
    const candidate = String(byName(f));
    if (passes(schema, candidate)) return candidate;
  }

  let value: string | undefined;
  if (has('email')) value = f.internet.email().toLowerCase();
  else if (has('url')) value = f.internet.url();
  else if (has('uuid') || has('guid')) value = f.string.uuid();
  else if (has('cuid') || has('cuid2')) value = 'c' + f.string.alphanumeric({ length: 24, casing: 'lower' });
  else if (has('ulid')) value = f.string.ulid();
  else if (has('nanoid')) value = f.string.nanoid();
  else if (has('datetime') || has('iso_datetime')) value = f.date.recent().toISOString();
  else if (has('date') || has('iso_date')) value = f.date.recent().toISOString().slice(0, 10);
  else if (has('time') || has('iso_time')) value = f.date.recent().toISOString().slice(11, 19);
  else if (has('ip') || has('ipv4') || has('ipv6')) {
    value = find('ip')?.version === 'v6' || has('ipv6') ? f.internet.ipv6() : f.internet.ipv4();
  } else if (has('cidr') || has('cidrv4') || has('cidrv6')) {
    value =
      find('cidr')?.version === 'v6' || has('cidrv6')
        ? `${f.internet.ipv6()}/${f.number.int({ min: 0, max: 128 })}`
        : `${f.internet.ipv4()}/${f.number.int({ min: 0, max: 32 })}`;
  } else if (has('base64')) value = Buffer.from(f.string.alphanumeric(12)).toString('base64');
  else if (has('base64url')) value = Buffer.from(f.string.alphanumeric(12)).toString('base64url');
  else if (has('emoji')) value = f.internet.emoji();
  else if (has('regex')) value = f.string.alphanumeric(8); // can't invert arbitrary regexes

  const exact = find('length')?.value;
  const min = exact ?? find('min')?.value;
  const max = exact ?? find('max')?.value;

  if (value === undefined) {
    // Free text: fit prefix / required substring / suffix inside the length limits.
    const prefix = find('startsWith')?.text ?? '';
    const suffix = find('endsWith')?.text ?? '';
    const insert = find('includes')?.text ?? '';
    const middle = insert && !(prefix + suffix).includes(insert) ? insert : '';
    const fixed = prefix.length + middle.length + suffix.length;
    let core = f.lorem.words({ min: 1, max: 3 });
    if (max !== undefined && fixed + core.length > max) core = core.slice(0, Math.max(0, max - fixed));
    if (min !== undefined && fixed + core.length < min) core += f.string.alpha(min - fixed - core.length);
    return prefix + core + middle + suffix;
  }

  // Formatted values: shorten / lengthen without breaking the format where we can.
  if (max !== undefined && value.length > max) {
    if (has('email')) value = `${f.string.alpha({ length: 1, casing: 'lower' })}${f.number.int(9)}@x.io`;
    else if (has('url')) value = `https://${f.string.alpha({ length: Math.max(1, max - 11), casing: 'lower' })}.io`;
    else value = value.slice(0, max);
  }
  if (min !== undefined && value.length < min) {
    const pad = f.string.alpha({ length: min - value.length, casing: 'lower' });
    if (has('email')) value = pad + value; // lengthen the local part
    else if (has('url')) value = `${value.replace(/\/$/, '')}/${pad}`;
    else value = value + pad;
  }
  return value;
}

function generateNumber(schema: AnyZod, fieldName: string, f: Faker): number {
  const checks = getChecks(schema);
  const isInt = checks.some((c) => c.kind === 'int' || c.kind === 'safeint' || c.kind === 'int32');
  // Nudge exclusive bounds (e.g. .positive() is 'min 0, exclusive') inward.
  const step = isInt ? 1 : 0.01;
  const mins = checks
    .filter((c) => c.kind === 'min' && c.value !== undefined)
    .map((c) => c.value! + (c.inclusive === false ? step : 0));
  const maxes = checks
    .filter((c) => c.kind === 'max' && c.value !== undefined)
    .map((c) => c.value! - (c.inclusive === false ? step : 0));
  const minCheck = mins.length ? Math.max(...mins) : undefined;
  const maxCheck = maxes.length ? Math.min(...maxes) : undefined;
  const multipleOf = checks.find((c) => c.kind === 'multipleOf')?.value;

  if (minCheck === undefined && maxCheck === undefined) {
    const byName = fakerForField(fieldName, 'number');
    if (byName) {
      const raw = Number(byName(f));
      const n = isInt ? Math.round(raw) : raw;
      if (passes(schema, n)) return n;
    }
  }
  // A max-only bound (e.g. .negative()) must pull the range below zero, and
  // min must never exceed max, or faker throws.
  let min = minCheck ?? (maxCheck !== undefined ? Math.min(0, maxCheck - 1000) : 0);
  let max = maxCheck ?? min + 1000;
  if (min > max) max = min;
  if (isInt) {
    min = Math.ceil(min);
    max = Math.max(min, Math.floor(max));
  }
  if (multipleOf !== undefined && multipleOf > 0) {
    const lo = Math.ceil(min / multipleOf);
    const hi = Math.floor(max / multipleOf);
    const k = lo <= hi ? f.number.int({ min: lo, max: hi }) : lo;
    const decimals = (String(multipleOf).split('.')[1] ?? '').length;
    return Number((k * multipleOf).toFixed(decimals));
  }
  return isInt ? f.number.int({ min, max }) : f.number.float({ min, max, fractionDigits: 2 });
}

function generateBigInt(schema: AnyZod, f: Faker): bigint {
  let min: bigint | undefined;
  let max: bigint | undefined;
  for (const c of getDef(schema)?.checks ?? []) {
    if (typeof c?.value !== 'bigint') continue;
    if (c.kind === 'min') min = c.value + (c.inclusive === false ? 1n : 0n);
    if (c.kind === 'max') max = c.value - (c.inclusive === false ? 1n : 0n);
  }
  const lo = min ?? (max !== undefined && max < 0n ? max - 1_000_000n : 0n);
  const hi = max ?? lo + 1_000_000n;
  const span = hi - lo > 1_000_000n ? 1_000_000n : hi - lo;
  return lo + BigInt(f.number.int({ min: 0, max: Number(span < 0n ? 0n : span) }));
}

function generateDate(schema: AnyZod, fieldName: string, f: Faker): Date {
  const checks = getChecks(schema);
  const min = checks.find((c) => c.kind === 'min')?.value;
  const max = checks.find((c) => c.kind === 'max')?.value;
  if (min === undefined && max === undefined) {
    const byName = fakerForField(fieldName, 'date');
    return byName ? (byName(f) as Date) : f.date.recent({ days: 365 });
  }
  const YEAR = 365 * 24 * 60 * 60 * 1000;
  const from = min ?? max! - YEAR;
  const to = max ?? min! + YEAR;
  return f.date.between({ from, to: Math.max(from, to) });
}

/**
 * Generates one object for an object schema, field by field. A field whose
 * value fails its own schema (refinements, pipelines, ...) gets a few retries.
 */
export function generateObject(schema: AnyZod, options: GenerateOptions = {}, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, fieldSchema] of Object.entries(getShape(schema))) {
    let value = generateValue(fieldSchema, key, options, depth);
    for (let attempt = 0; attempt < 3 && !passes(fieldSchema, value); attempt++) {
      value = generateValue(fieldSchema, key, options, depth);
    }
    if (value !== undefined) out[key] = value;
  }
  return out;
}
