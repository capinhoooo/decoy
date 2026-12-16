import { Address } from '@stellar/stellar-sdk';

// Plain assignment of a "__proto__" key would change the prototype and drop the value.
function setOwn(o: Record<string, unknown>, k: string, value: unknown) {
  Object.defineProperty(o, k, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Converts SDK native values to plain JSON: bigint to decimal string, bytes to
 * hex, Address to strkey, Map to object. JSON.stringify throws on bigint.
 */
export function toJsonSafe(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (v instanceof Address) return v.toString();
  if (Array.isArray(v)) return v.map(toJsonSafe);
  if (v instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of v) setOwn(out, String(toJsonSafe(k)), toJsonSafe(val));
    return out;
  }
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) setOwn(out, k, toJsonSafe(val));
    return out;
  }
  return String(v);
}
