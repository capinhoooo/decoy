/**
 * Reads the `contractmetav0` custom section (SEP-46) of a Wasm module: a stream of
 * XDR `SCMetaEntry` values, each `SC_META_V0 { string key; string val; }`.
 */
export type ContractMeta = Map<string, string[]>;

function leb128(b: Uint8Array, at: number): [number, number] {
  let n = 0;
  let shift = 0;
  for (;;) {
    if (at >= b.length) throw new Error('truncated wasm');
    const byte = b[at++]!;
    n += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [n, at];
    shift += 7;
    if (shift > 35) throw new Error('bad leb128');
  }
}

function xdrStrings(p: Uint8Array, meta: ContractMeta) {
  const view = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const text = new TextDecoder('utf-8', { fatal: true });
  let at = 0;
  const str = () => {
    const len = view.getUint32(at);
    at += 4;
    if (at + len > p.length) throw new Error('truncated meta');
    const s = text.decode(p.subarray(at, at + len));
    at += len + ((4 - (len % 4)) % 4);
    return s;
  };
  while (at < p.length) {
    if (view.getInt32(at) !== 0) throw new Error('unknown SCMetaEntry kind');
    at += 4;
    const key = str();
    const val = str();
    meta.set(key, [...(meta.get(key) ?? []), val]);
  }
}

export function contractMeta(wasm: Uint8Array): ContractMeta {
  if (
    wasm.length < 8 ||
    wasm[0] !== 0 ||
    wasm[1] !== 0x61 ||
    wasm[2] !== 0x73 ||
    wasm[3] !== 0x6d
  ) {
    throw new Error('not a wasm module');
  }
  const meta: ContractMeta = new Map();
  let at = 8;
  while (at < wasm.length) {
    const id = wasm[at++]!;
    let size: number;
    [size, at] = leb128(wasm, at);
    const end = at + size;
    if (end > wasm.length) throw new Error('truncated wasm');
    if (id === 0) {
      const [nameLen, p] = leb128(wasm, at);
      const name = new TextDecoder().decode(wasm.subarray(p, p + nameLen));
      if (name === 'contractmetav0') xdrStrings(wasm.subarray(p + nameLen, end), meta);
    }
    at = end;
  }
  return meta;
}
