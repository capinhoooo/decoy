// Anonymous Decoy claim: the prover owns some leaf in a committed root, without saying which.
// Hashes are Poseidon2 (BN254, t=4) with message_size == input length, matching
// soroban_poseidon::poseidon2_hash::<4, Bn254Fr> on chain.

use poseidon::poseidon2::Poseidon2;

global DEPTH: u32 = 20;

fn hash2(a: Field, b: Field) -> Field {
    Poseidon2::hash([a, b], 2)
}

// Binds the note to one exploit Wasm: a note committed before the Wasm hash was public
// cannot be reused for someone else's exploit. Length 4 domain-separates it from hash2.
pub fn leaf_of(nullifier: Field, secret: Field, wasm_hi: Field, wasm_lo: Field) -> Field {
    Poseidon2::hash([nullifier, secret, wasm_hi, wasm_lo], 4)
}

// Scoped to one tripwire, so the same note gives unrelated nullifiers on other fleets.
pub fn nullifier_hash_of(nullifier: Field, tripwire: Field) -> Field {
    hash2(nullifier, tripwire)
}

pub fn root_of(leaf: Field, siblings: [Field; DEPTH], bits: [Field; DEPTH]) -> Field {
    let mut cur = leaf;
    for i in 0..DEPTH {
        let bit = bits[i];
        assert(bit * (1 - bit) == 0, "path bit not binary");
        let sib = siblings[i];
        // bit 0: cur is the left child; bit 1: cur is the right child.
        let left = cur + bit * (sib - cur);
        let right = sib + bit * (cur - sib);
        cur = hash2(left, right);
    }
    cur
}

fn main(
    root: pub Field,
    nullifier_hash: pub Field,
    recipient: pub Field,
    tripwire: pub Field,
    wasm_hi: pub Field,
    wasm_lo: pub Field,
    nullifier: Field,
    secret: Field,
    path_siblings: [Field; DEPTH],
    path_bits: [Field; DEPTH],
) {
    // The contract derives these from sha256 digests; the checks keep the encoding canonical.
    // recipient is otherwise unconstrained: the verifier binds it through the public inputs.
    recipient.assert_max_bit_size::<248>();
    tripwire.assert_max_bit_size::<248>();
    wasm_hi.assert_max_bit_size::<128>();
    wasm_lo.assert_max_bit_size::<128>();

    assert(nullifier_hash_of(nullifier, tripwire) == nullifier_hash, "nullifier hash mismatch");

    let leaf = leaf_of(nullifier, secret, wasm_hi, wasm_lo);
    assert(root_of(leaf, path_siblings, path_bits) == root, "root mismatch");
}

global NF: Field = 0x0badc0de;
global SECRET: Field = 0x5ec2e7;
global RECIPIENT: Field = 0xab;
global TRIPWIRE: Field = 0x7219;
global HI: Field = 0x1111;
global LO: Field = 0x2222;

fn sample_path() -> ([Field; DEPTH], [Field; DEPTH]) {
    let mut siblings = [0; DEPTH];
    let mut bits = [0; DEPTH];
    for i in 0..DEPTH {
        siblings[i] = (i as Field) * 7 + 3;
        bits[i] = ((i % 3) == 1) as Field;
    }
    (siblings, bits)
}

fn sample_root() -> Field {
    let (siblings, bits) = sample_path();
    root_of(leaf_of(NF, SECRET, HI, LO), siblings, bits)
}

#[test]
fn valid_claim() {
    let (siblings, bits) = sample_path();
    let nf = nullifier_hash_of(NF, TRIPWIRE);
    main(sample_root(), nf, RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET, siblings, bits);
}

#[test]
fn valid_claim_first_leaf_of_empty_tree() {
    let mut zeros = [0; DEPTH];
    for i in 1..DEPTH {
        zeros[i] = hash2(zeros[i - 1], zeros[i - 1]);
    }
    let bits = [0; DEPTH];
    let root = root_of(leaf_of(NF, SECRET, HI, LO), zeros, bits);
    main(root, nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET, zeros, bits);
}

#[test(should_fail_with = "root mismatch")]
fn wrong_sibling() {
    let (mut siblings, bits) = sample_path();
    siblings[5] += 1;
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET, siblings, bits);
}

#[test(should_fail_with = "root mismatch")]
fn wrong_path_direction() {
    let (siblings, mut bits) = sample_path();
    bits[0] = 1 - bits[0];
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET, siblings, bits);
}

#[test(should_fail_with = "path bit not binary")]
fn non_binary_path_bit() {
    let (siblings, mut bits) = sample_path();
    bits[3] = 2;
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET, siblings, bits);
}

#[test(should_fail_with = "nullifier hash mismatch")]
fn wrong_nullifier_hash() {
    let (siblings, bits) = sample_path();
    let other = nullifier_hash_of(NF + 1, TRIPWIRE);
    main(sample_root(), other, RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET, siblings, bits);
}

#[test(should_fail_with = "nullifier hash mismatch")]
fn wrong_nullifier_secret() {
    // A different nullifier changes the leaf too; the nullifier check fires first.
    let (siblings, bits) = sample_path();
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO, NF + 1, SECRET, siblings, bits);
}

#[test(should_fail_with = "root mismatch")]
fn wrong_secret() {
    let (siblings, bits) = sample_path();
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO, NF, SECRET + 1, siblings, bits);
}

#[test(should_fail_with = "nullifier hash mismatch")]
fn proof_for_another_tripwire() {
    let (siblings, bits) = sample_path();
    let nf = nullifier_hash_of(NF, TRIPWIRE);
    main(sample_root(), nf, RECIPIENT, TRIPWIRE + 1, HI, LO, NF, SECRET, siblings, bits);
}

#[test(should_fail_with = "root mismatch")]
fn note_for_another_exploit() {
    let (siblings, bits) = sample_path();
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, HI, LO + 1, NF, SECRET, siblings, bits);
}

#[test(should_fail)]
fn recipient_out_of_range() {
    let (siblings, bits) = sample_path();
    let big = 0x0100000000000000000000000000000000000000000000000000000000000000;
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), big, TRIPWIRE, HI, LO, NF, SECRET, siblings, bits);
}

#[test(should_fail)]
fn wasm_limb_out_of_range() {
    let (siblings, bits) = sample_path();
    let big = 0x0100000000000000000000000000000000;
    main(sample_root(), nullifier_hash_of(NF, TRIPWIRE), RECIPIENT, TRIPWIRE, big, LO, NF, SECRET, siblings, bits);
}
