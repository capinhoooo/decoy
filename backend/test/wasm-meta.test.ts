import { describe, expect, test } from 'bun:test';
import { contractMeta } from '../src/lib/stellar/wasm-meta.ts';

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const xstr = (s: string) => {
  const b = [...new TextEncoder().encode(s)];
  return [...u32(b.length), ...b, ...new Array((4 - (b.length % 4)) % 4).fill(0)];
};
const entry = (k: string, v: string) => [...u32(0), ...xstr(k), ...xstr(v)];
const custom = (name: string, payload: number[]) => {
  const n = [...new TextEncoder().encode(name)];
  const body = [n.length, ...n, ...payload];
  return [0, body.length, ...body];
};
const wasm = (...sections: number[][]) =>
  new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]);

describe('contractMeta', () => {
  test('reads repeated keys in order and ignores other sections', () => {
    const m = contractMeta(
      wasm(
        custom('contractspecv0', [1, 2, 3]),
        custom('contractmetav0', [
          ...entry('bldopt', '--locked'),
          ...entry('bldopt', '--package=tripwire'),
          ...entry('source_sha256', 'ab'),
        ]),
      ),
    );
    expect(m.get('bldopt')).toEqual(['--locked', '--package=tripwire']);
    expect(m.get('source_sha256')).toEqual(['ab']);
  });
  test('rejects a non-wasm and a truncated section', () => {
    expect(() => contractMeta(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(
      'not a wasm module',
    );
    expect(() => contractMeta(wasm([0, 50, 1]))).toThrow('truncated wasm');
  });
  test('rejects an unknown entry kind', () => {
    expect(() =>
      contractMeta(wasm(custom('contractmetav0', [...u32(1), ...xstr('k'), ...xstr('v')]))),
    ).toThrow('unknown SCMetaEntry kind');
  });
});
