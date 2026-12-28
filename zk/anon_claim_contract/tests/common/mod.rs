//! Witness helpers shared by the examples (which write Prover.toml) and the tests (which
//! replay the sample claim on chain). The sample secrets are fixed so the fixture is
//! reproducible; a real hunter draws nullifier and secret from a CSPRNG.
#![allow(dead_code)]

use anon_claim_contract::{address_field, poseidon2, wasm_limbs, zeros, DEPTH};
use soroban_poseidon::Poseidon2Sponge;
use soroban_sdk::{crypto::bn254::Bn254Fr, Address, Bytes, BytesN, Env};
use std::fmt::Write as _;

/// contracts/exploit-demo built with `stellar contract build`; frozen so its hash is stable.
pub const EXPLOIT_WASM: &[u8] = include_bytes!("../../fixtures/exploit.wasm");
pub const LEAVES: u32 = 5;
pub const HUNTER_INDEX: u32 = 2;

pub const TRIPWIRE_ID: [u8; 32] = [0x7a; 32];

pub fn contract_at(env: &Env, id: [u8; 32]) -> Address {
    Address::from_str(env, &stellar_strkey::Contract(id).to_string())
}

pub fn tripwire(env: &Env) -> Address {
    contract_at(env, TRIPWIRE_ID)
}

/// A fresh contract address (smart account). A fresh G address works only for native XLM
/// (the SAC creates the account); a credit asset needs an existing trustline.
pub fn recipient(env: &Env) -> Address {
    contract_at(env, [0xb0; 32])
}

/// Recipient of the forged proof in zk/forged_claim.
pub fn thief(env: &Env) -> Address {
    contract_at(env, [0xee; 32])
}

pub const FORGED_NULLIFIER_HASH: u64 = 0xf0_49ed;

pub fn field(env: &Env, x: u64) -> BytesN<32> {
    let mut b = [0u8; 32];
    b[24..].copy_from_slice(&x.to_be_bytes());
    BytesN::from_array(env, &b)
}

pub fn exploit_hash(env: &Env) -> BytesN<32> {
    env.crypto()
        .sha256(&Bytes::from_slice(env, EXPLOIT_WASM))
        .to_bytes()
}

pub fn hunter_note(env: &Env) -> (BytesN<32>, BytesN<32>) {
    (field(env, 0x0dec_0a11_f00d), field(env, 0x5ec2_e7ba_be42))
}

fn sponge(env: &Env) -> Poseidon2Sponge<4, Bn254Fr> {
    Poseidon2Sponge::<4, Bn254Fr>::new(env)
}

pub fn leaf(
    env: &Env,
    nullifier: &BytesN<32>,
    secret: &BytesN<32>,
    wasm: &BytesN<32>,
) -> BytesN<32> {
    let (hi, lo) = wasm_limbs(env, wasm);
    poseidon2(env, &mut sponge(env), &[nullifier, secret, &hi, &lo])
}

pub fn nullifier_hash(env: &Env, nullifier: &BytesN<32>, scope: &Address) -> BytesN<32> {
    poseidon2(
        env,
        &mut sponge(env),
        &[nullifier, &address_field(env, scope)],
    )
}

/// Other hunters' leaves around ours: the anonymity set of the fixture.
pub fn leaves(env: &Env) -> std::vec::Vec<BytesN<32>> {
    let (nf, secret) = hunter_note(env);
    (0..LEAVES as u64)
        .map(|i| {
            if i == HUNTER_INDEX as u64 {
                leaf(env, &nf, &secret, &exploit_hash(env))
            } else {
                let other_wasm = env
                    .crypto()
                    .sha256(&Bytes::from_array(env, &[i as u8; 7]))
                    .to_bytes();
                leaf(
                    env,
                    &field(env, 1000 + i),
                    &field(env, 2000 + i),
                    &other_wasm,
                )
            }
        })
        .collect()
}

/// Siblings, direction bits and root for `index` in the zero-padded tree of `leaves`.
pub fn merkle_path(
    env: &Env,
    leaves: &[BytesN<32>],
    index: u32,
) -> (std::vec::Vec<BytesN<32>>, std::vec::Vec<u32>, BytesN<32>) {
    let z = zeros(env);
    let mut s = sponge(env);
    let mut level_nodes = leaves.to_vec();
    let mut idx = index as usize;
    let (mut siblings, mut bits) = (vec![], vec![]);
    for level in 0..DEPTH {
        let zero = z.get(level).expect("zero");
        siblings.push(level_nodes.get(idx ^ 1).cloned().unwrap_or(zero.clone()));
        bits.push((idx & 1) as u32);
        level_nodes = level_nodes
            .chunks(2)
            .map(|p| poseidon2(env, &mut s, &[&p[0], p.get(1).unwrap_or(&zero)]))
            .collect();
        idx >>= 1;
    }
    (siblings, bits, level_nodes[0].clone())
}

pub fn hex32(b: &BytesN<32>) -> String {
    b.to_array().iter().fold(String::new(), |mut s, x| {
        write!(s, "{x:02x}").expect("write to string");
        s
    })
}

pub fn parse_hex32(env: &Env, s: &str) -> BytesN<32> {
    let s = s.trim_start_matches("0x");
    assert_eq!(s.len(), 64, "expected 32 bytes of hex: {s}");
    let mut b = [0u8; 32];
    for (i, out) in b.iter_mut().enumerate() {
        *out = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).expect("hex");
    }
    BytesN::from_array(env, &b)
}

/// Prover.toml for the note at `index`, plus the root and nullifier hash it proves.
#[allow(clippy::too_many_arguments)]
pub fn prover_toml(
    env: &Env,
    leaves: &[BytesN<32>],
    index: u32,
    nullifier: &BytesN<32>,
    secret: &BytesN<32>,
    recipient: &Address,
    scope: &Address,
    wasm: &BytesN<32>,
) -> (String, BytesN<32>, BytesN<32>) {
    assert_eq!(
        leaves.get(index as usize),
        Some(&leaf(env, nullifier, secret, wasm)),
        "the note is not the leaf at index {index}"
    );
    let (siblings, bits, root) = merkle_path(env, leaves, index);
    let (hi, lo) = wasm_limbs(env, wasm);
    let nf = nullifier_hash(env, nullifier, scope);
    let q = |b: &BytesN<32>| format!("\"0x{}\"", hex32(b));
    let mut out = String::from("# Generated by zk/anon_claim_contract; do not edit.\n");
    for (k, v) in [
        ("root", &root),
        ("nullifier_hash", &nf),
        ("recipient", &address_field(env, recipient)),
        ("tripwire", &address_field(env, scope)),
        ("wasm_hi", &hi),
        ("wasm_lo", &lo),
        ("nullifier", nullifier),
        ("secret", secret),
    ] {
        writeln!(out, "{k} = {}", q(v)).expect("write");
    }
    let sib: std::vec::Vec<String> = siblings.iter().map(q).collect();
    writeln!(out, "path_siblings = [{}]", sib.join(", ")).expect("write");
    let b: std::vec::Vec<String> = bits.iter().map(|x| format!("\"{x}\"")).collect();
    writeln!(out, "path_bits = [{}]", b.join(", ")).expect("write");
    (out, root, nf)
}
