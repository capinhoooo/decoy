// Everything the prover loads comes from this origin, pinned by hash where it matters.
export const ASSETS = {
  exploit: '/zk/reference-exploit.wasm',
  bbWasm: '/zk/barretenberg.wasm.gz',
  srsG1: '/zk/srs-g1.dat',
  srsG2: '/zk/srs-g2.dat',
} as const

/** sha256 of the first 2^17 compressed BN254 G1 points of bb's SRS, and of its G2 point. */
export const SRS_SHA256 = {
  g1: 'fad8203ae1fd103658d4bb33b2b4cf126a28352b5de4684737cff23cc15fb94b',
  g2: '01797bfc4de5a96f0e516a9ea4537d18786dc30cb991aca4274c95822b69c32f',
} as const

/** The reference exploit's Wasm hash, as in zk/anon_claim_contract/fixtures. */
export const REFERENCE_EXPLOIT_SHA256 =
  'ba43bd4932adb5a45284ea9b45002fa1612716b9d22d92a0fb70066c9c778d0e'
