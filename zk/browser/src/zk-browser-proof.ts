/**
 * Anonymous-claim witness and proof with bb.js and noir_js, for the browser and Node.
 * Matches the claimer: same Poseidon2, address encoding, Wasm limbs and tree as
 * zk/anon_claim_contract, and `bb prove -t evm` (UltraHonk, ZK, Keccak transcript).
 */
import { Barretenberg, BackendType, UltraHonkBackend, type BackendOptions } from "@aztec-foundation/bb.js";
import { Noir, type CompiledCircuit, type InputMap } from "@noir-lang/noir_js";
import { Address } from "@stellar/stellar-sdk";

export const DEPTH = 20;
export const PUBLIC_INPUTS = 6;
/** Same as `bb prove -t evm`: Keccak transcript with ZK. */
export const TARGET = { verifierTarget: "evm" } as const;
/** bb.js loads the SRS in 2^17-point chunks; one chunk covers the 4,758-gate circuit. */
export const SRS_POINTS = 2 ** 17;

export const BN254_FR = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;

export type Bytes32 = Uint8Array;

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export function fromHex(s: string): Bytes32 {
  const h = s.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new Error(`expected 32 bytes of hex: ${s}`);
  return Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
}

const toBig = (b: Bytes32) => BigInt(`0x${toHex(b) || "0"}`);

/** A field element the circuit and contract accept: 32 bytes below the BN254 modulus. */
export function assertCanonical(b: Bytes32, what: string) {
  if (b.length !== 32 || toBig(b) >= BN254_FR) throw new Error(`${what} is not a canonical BN254 field element`);
}

/** Random field element from the platform CSPRNG, top byte cleared (248 bits, like `randomField` in scripts). */
export function randomField(): Bytes32 {
  const b = crypto.getRandomValues(new Uint8Array(32));
  b[0] = 0;
  return b;
}

async function sha256(data: Uint8Array): Promise<Bytes32> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
}

/** The claimer's `address_field`: sha256 of the address ScVal XDR, top byte cleared. */
export async function addressField(strkey: string): Promise<Bytes32> {
  const h = await sha256(new Uint8Array(Address.fromString(strkey).toScVal().toXDR()));
  h[0] = 0;
  return h;
}

/** The claimer's `wasm_limbs`: a 32-byte hash as two 128-bit limbs (high, low). */
export function wasmLimbs(hash: Bytes32): [Bytes32, Bytes32] {
  if (hash.length !== 32) throw new Error("wasm hash must be 32 bytes");
  const hi = new Uint8Array(32);
  const lo = new Uint8Array(32);
  hi.set(hash.subarray(0, 16), 16);
  lo.set(hash.subarray(16), 16);
  return [hi, lo];
}

export const wasmHash = (wasm: Uint8Array) => sha256(wasm);

/**
 * Poseidon2 over BN254 with t=4 and the input length as IV, the hash of noir-lang/poseidon
 * v0.4.0 `Poseidon2::hash(xs, xs.len())` and soroban-poseidon `poseidon2_hash::<4, Bn254Fr>`.
 */
export class Hasher {
  constructor(readonly api: Barretenberg) {}

  async hash(xs: Bytes32[]): Promise<Bytes32> {
    for (const x of xs) assertCanonical(x, "hash input");
    return (await this.api.poseidon2Hash({ inputs: xs })).hash;
  }

  async leaf(nullifier: Bytes32, secret: Bytes32, wasm: Bytes32): Promise<Bytes32> {
    const [hi, lo] = wasmLimbs(wasm);
    return this.hash([nullifier, secret, hi, lo]);
  }

  async nullifierHash(nullifier: Bytes32, tripwire: string): Promise<Bytes32> {
    return this.hash([nullifier, await addressField(tripwire)]);
  }

  /** zero[0] = 0, zero[i+1] = H(zero[i], zero[i]). */
  async zeros(): Promise<Bytes32[]> {
    const out: Bytes32[] = [new Uint8Array(32)];
    while (out.length < DEPTH) out.push(await this.hash([out.at(-1)!, out.at(-1)!]));
    return out;
  }

  /** Root after each append, with the claimer's frontier update (`AnonClaim::commit`). */
  async roots(leaves: Bytes32[]): Promise<Bytes32[]> {
    const z = await this.zeros();
    const frontier = [...z];
    const out: Bytes32[] = [];
    for (const [index, leaf] of leaves.entries()) {
      if (index >= 2 ** DEPTH) throw new Error("tree full");
      let cur = leaf;
      for (let level = 0; level < DEPTH; level++) {
        if (((index >> level) & 1) === 0) {
          frontier[level] = cur;
          cur = await this.hash([cur, z[level]!]);
        } else {
          cur = await this.hash([frontier[level]!, cur]);
        }
      }
      out.push(cur);
    }
    return out;
  }

  /** Siblings, direction bits and root for `index` in the zero-padded tree of `leaves`. */
  async path(leaves: Bytes32[], index: number): Promise<{ siblings: Bytes32[]; bits: number[]; root: Bytes32 }> {
    if (!Number.isInteger(index) || index < 0 || index >= leaves.length) throw new Error(`no leaf at ${index}`);
    const z = await this.zeros();
    let nodes = [...leaves];
    let idx = index;
    const siblings: Bytes32[] = [];
    const bits: number[] = [];
    for (let level = 0; level < DEPTH; level++) {
      siblings.push(nodes[idx ^ 1] ?? z[level]!);
      bits.push(idx & 1);
      const next: Bytes32[] = [];
      for (let i = 0; i < nodes.length; i += 2) next.push(await this.hash([nodes[i]!, nodes[i + 1] ?? z[level]!]));
      nodes = next;
      idx >>= 1;
    }
    return { siblings, bits, root: nodes[0]! };
  }
}

export interface Note {
  nullifier: Bytes32;
  secret: Bytes32;
  wasmHash: Bytes32;
}

export interface Witness {
  inputs: InputMap;
  root: Bytes32;
  nullifierHash: Bytes32;
}

const fieldHex = (b: Bytes32) => `0x${toHex(b)}`;

/** Circuit inputs for the note at `index` of `leaves`, the same values zkwit writes to Prover.toml. */
export async function witnessInputs(
  h: Hasher,
  w: { leaves: Bytes32[]; index: number; note: Note; recipient: string; tripwire: string },
): Promise<Witness> {
  const { note } = w;
  assertCanonical(note.nullifier, "nullifier");
  assertCanonical(note.secret, "secret");
  const leaf = await h.leaf(note.nullifier, note.secret, note.wasmHash);
  if (toHex(leaf) !== toHex(w.leaves[w.index] ?? new Uint8Array())) throw new Error(`the note is not the leaf at index ${w.index}`);
  const { siblings, bits, root } = await h.path(w.leaves, w.index);
  const [hi, lo] = wasmLimbs(note.wasmHash);
  const nullifierHash = await h.nullifierHash(note.nullifier, w.tripwire);
  const inputs: InputMap = {
    root: fieldHex(root),
    nullifier_hash: fieldHex(nullifierHash),
    recipient: fieldHex(await addressField(w.recipient)),
    tripwire: fieldHex(await addressField(w.tripwire)),
    wasm_hi: fieldHex(hi),
    wasm_lo: fieldHex(lo),
    nullifier: fieldHex(note.nullifier),
    secret: fieldHex(note.secret),
    path_siblings: siblings.map(fieldHex),
    path_bits: bits.map(String),
  };
  return { inputs, root, nullifierHash };
}

export interface Proof {
  /** 7,616 bytes, the layout of `bb prove -t evm` and `claim_anon`'s `proof`. */
  proof: Uint8Array;
  /** 6 x 32 bytes, the layout of bb's `public_inputs` file and `claim_anon`'s `public_inputs`. */
  publicInputs: Uint8Array;
}

export interface ProverOptions {
  /** 1 needs no SharedArrayBuffer; more needs a cross-origin isolated page (COOP + COEP). */
  threads?: number;
  /** Force the Wasm backend in Node; by default bb.js uses its native binary there. */
  wasm?: boolean;
  logger?: (msg: string) => void;
  /**
   * Self-hosted SRS: the first SRS_POINTS points of bb's `g1_compressed.dat` (32 B each) and
   * `g2.dat`. Without it bb.js downloads BN254 and Grumpkin points from crs.aztec-cdn.foundation.
   */
  srs?: { g1Compressed: Uint8Array; g2: Uint8Array };
}

/** bb.js and noir_js for one compiled circuit (`nargo compile` output, nargo 1.0.0). */
export class Prover {
  private constructor(
    readonly api: Barretenberg,
    readonly circuit: CompiledCircuit,
    private readonly backend: UltraHonkBackend,
    readonly hasher: Hasher,
  ) {}

  static async create(circuit: CompiledCircuit, o: ProverOptions = {}): Promise<Prover> {
    const opts: BackendOptions = { threads: o.threads, srsSize: SRS_POINTS, logger: o.logger, skipSrsInit: !!o.srs };
    if (o.wasm) opts.backend = BackendType.Wasm;
    const api = await Barretenberg.new(opts);
    if (o.srs) {
      if (o.srs.g1Compressed.length !== SRS_POINTS * 32 || o.srs.g2.length !== 128) throw new Error("SRS must be 2^17 compressed G1 points and one G2 point");
      await api.srsInitSrs({ pointsBuf: o.srs.g1Compressed, numPoints: SRS_POINTS, g2Point: o.srs.g2 });
    }
    return new Prover(api, circuit, new UltraHonkBackend(circuit.bytecode, api), new Hasher(api));
  }

  async verificationKey(): Promise<Uint8Array> {
    return this.backend.getVerificationKey(TARGET);
  }

  /** Executes the circuit (witness), then proves it. Throws if a constraint fails. */
  async prove(inputs: InputMap): Promise<Proof> {
    const { witness } = await new Noir(this.circuit).execute(inputs);
    const p = await this.backend.generateProof(witness, TARGET);
    if (p.publicInputs.length !== PUBLIC_INPUTS) throw new Error(`expected ${PUBLIC_INPUTS} public inputs, got ${p.publicInputs.length}`);
    const publicInputs = new Uint8Array(PUBLIC_INPUTS * 32);
    p.publicInputs.forEach((x, i) => publicInputs.set(fromHex(x), i * 32));
    return { proof: p.proof, publicInputs };
  }

  async verify(p: Proof): Promise<boolean> {
    const publicInputs = Array.from({ length: PUBLIC_INPUTS }, (_, i) => fieldHex(p.publicInputs.subarray(i * 32, i * 32 + 32)));
    return this.backend.verifyProof({ proof: p.proof, publicInputs }, TARGET);
  }

  destroy() {
    return this.api.destroy();
  }
}
