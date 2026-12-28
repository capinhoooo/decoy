// Fastify validator and serializer compilers that never generate code, for runtimes that forbid
// eval (Cloudflare Workers). They cover the JSON Schema subset the routes use: flat querystrings
// of string/integer with pattern, minimum, maximum, default, required, additionalProperties false,
// JSON bodies of objects, arrays and strings (anyOf, length and item bounds), and response
// schemas made of object properties, items and primitives.

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  required?: string[];
  additionalProperties?: boolean;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  anyOf?: Schema[];
}

type Result = { value: unknown } | { error: Error };

class ValidationError extends Error {
  validation = true;
  validationContext = 'querystring';
  statusCode = 400;
}

class BodyValidationError extends ValidationError {
  override validationContext = 'body';
}

function fail(msg: string): Result {
  return { error: new ValidationError(msg) };
}

function checkScalar(name: string, s: Schema, raw: unknown): { ok: true; v: unknown } | { ok: false; msg: string } {
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  let v = raw;
  if (types.includes('integer') || types.includes('number')) {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!Number.isFinite(n)) return { ok: false, msg: `querystring/${name} must be ${types[0]}` };
    if (types.includes('integer') && !Number.isInteger(n)) return { ok: false, msg: `querystring/${name} must be integer` };
    if (s.minimum !== undefined && n < s.minimum) return { ok: false, msg: `querystring/${name} must be >= ${s.minimum}` };
    if (s.maximum !== undefined && n > s.maximum) return { ok: false, msg: `querystring/${name} must be <= ${s.maximum}` };
    v = n;
  } else if (types.includes('string')) {
    if (typeof raw !== 'string') return { ok: false, msg: `querystring/${name} must be string` };
    if (s.pattern && !new RegExp(s.pattern, 'u').test(raw)) {
      return { ok: false, msg: `querystring/${name} must match pattern "${s.pattern}"` };
    }
  }
  if (s.enum && !s.enum.includes(v)) return { ok: false, msg: `querystring/${name} must be one of the allowed values` };
  return { ok: true, v };
}

/** validatorCompiler for flat object schemas (querystrings). */
export function validatorCompiler({ schema }: { schema: Schema }) {
  const props = schema.properties ?? {};
  return (data: unknown): Result => {
    if (typeof data !== 'object' || data === null) return fail('querystring must be object');
    const input = data as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input)) {
      if (!(key in props)) {
        if (schema.additionalProperties === false) return fail(`querystring must NOT have additional properties`);
        out[key] = input[key];
      }
    }
    for (const [key, s] of Object.entries(props)) {
      let raw = input[key];
      // A repeated query key arrives as an array; like Ajv without array coercion, reject it.
      if (Array.isArray(raw)) return fail(`querystring/${key} must be ${String(s.type)}`);
      if (raw === undefined) {
        if (s.default !== undefined) out[key] = s.default;
        else if (schema.required?.includes(key)) return fail(`querystring must have required property '${key}'`);
        continue;
      }
      const r = checkScalar(key, s, raw);
      if (!r.ok) return fail(r.msg);
      raw = r.v;
      out[key] = raw;
    }
    return { value: out };
  };
}

function pick(s: Schema | undefined, v: unknown): unknown {
  if (!s || v === null || v === undefined) return v;
  if (Array.isArray(v)) return s.items ? v.map((x) => pick(s.items, x)) : v;
  if (typeof v === 'object' && s.properties) {
    if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return v;
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, ps] of Object.entries(s.properties)) if (o[k] !== undefined) out[k] = pick(ps, o[k]);
    if (s.additionalProperties === true) for (const k of Object.keys(o)) if (!(k in out)) out[k] = o[k];
    return out;
  }
  return v;
}

/** serializerCompiler: keeps only the fields the response schema lists, like fast-json-stringify. */
export function serializerCompiler({ schema }: { schema: Schema }) {
  return (data: unknown): string => JSON.stringify(pick(schema, data));
}

/** Why `v` does not match `s`, or null. No coercion: JSON bodies keep their types. */
function bodyProblem(s: Schema, v: unknown, at: string): string | null {
  if (s.anyOf) {
    const ok = s.anyOf.some((alt) => bodyProblem(alt, v, at) === null);
    return ok ? null : `${at} must match a schema in anyOf`;
  }
  switch (s.type) {
    case 'object': {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) return `${at} must be object`;
      const o = v as Record<string, unknown>;
      const props = s.properties ?? {};
      for (const k of s.required ?? []) {
        if (!Object.hasOwn(o, k)) return `${at} must have required property '${k}'`;
      }
      for (const k of Object.keys(o)) {
        if (!Object.hasOwn(props, k)) {
          if (s.additionalProperties === false) return `${at} must NOT have additional properties`;
          continue;
        }
        const p = bodyProblem(props[k] as Schema, o[k], `${at}/${k}`);
        if (p) return p;
      }
      return null;
    }
    case 'array': {
      if (!Array.isArray(v)) return `${at} must be array`;
      if (s.minItems !== undefined && v.length < s.minItems) return `${at} must NOT have fewer than ${s.minItems} items`;
      if (s.maxItems !== undefined && v.length > s.maxItems) return `${at} must NOT have more than ${s.maxItems} items`;
      if (s.items) {
        for (let i = 0; i < v.length; i++) {
          const p = bodyProblem(s.items, v[i], `${at}/${i}`);
          if (p) return p;
        }
      }
      return null;
    }
    case 'string': {
      if (typeof v !== 'string') return `${at} must be string`;
      if (s.minLength !== undefined && v.length < s.minLength) return `${at} must NOT have fewer than ${s.minLength} characters`;
      if (s.maxLength !== undefined && v.length > s.maxLength) return `${at} must NOT have more than ${s.maxLength} characters`;
      if (s.pattern && !new RegExp(s.pattern, 'u').test(v)) return `${at} must match pattern "${s.pattern}"`;
      return null;
    }
    default:
      return `${at} has an unsupported schema`;
  }
}

/**
 * validatorCompiler for JSON request bodies, used by both the Fastify routes and the Worker
 * router so a body is accepted or refused alike, with the same message, on both stacks.
 */
export function bodyValidatorCompiler({ schema }: { schema: unknown }) {
  return (data: unknown): Result => {
    const p = bodyProblem(schema as Schema, data, 'body');
    return p ? { error: new BodyValidationError(p) } : { value: data };
  };
}
