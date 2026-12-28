//! Witness tool for real claims, with the contract's own hashing.
//!
//!   zkwit leaf
//!       stdin: nullifier, secret, wasm_hash; prints the leaf to commit
//!   zkwit prover <out.toml> <index> <recipient> <tripwire> <wasm_hash>
//!       stdin: nullifier, secret, then every leaf; writes Prover.toml (mode 0600) for
//!       the leaf at <index>, prints root and nullifier hash
//!   zkwit roots
//!       stdin: leaves in index order; prints the root after each insertion
//!
//! Field values are 32-byte hex, one per line; addresses are strkeys (G or C). The note
//! is read from stdin so it never shows in another user's `ps`.

#[path = "../tests/common/mod.rs"]
mod common;

use anon_claim_contract::{poseidon2, zeros, DEPTH};
use common::*;
use soroban_poseidon::Poseidon2Sponge;
use soroban_sdk::{crypto::bn254::Bn254Fr, Address, BytesN, Env};
use std::io::{Read, Write};

fn stdin_lines() -> Vec<String> {
    let mut s = String::new();
    std::io::stdin().read_to_string(&mut s).expect("read stdin");
    s.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect()
}

/// Root after each append, with the contract's frontier update (`AnonClaim::commit`).
fn roots(env: &Env, leaves: &[BytesN<32>]) -> Vec<BytesN<32>> {
    let z = zeros(env);
    let mut frontier: Vec<BytesN<32>> = z.iter().collect();
    let mut sponge = Poseidon2Sponge::<4, Bn254Fr>::new(env);
    let mut out = Vec::with_capacity(leaves.len());
    for (index, leaf) in leaves.iter().enumerate() {
        assert!(index < 1 << DEPTH, "tree full");
        let mut cur = leaf.clone();
        for (level, node) in frontier.iter_mut().enumerate() {
            if (index >> level) & 1 == 0 {
                *node = cur.clone();
                let zero = z.get(level as u32).expect("DEPTH zeros");
                cur = poseidon2(env, &mut sponge, &[&cur, &zero]);
            } else {
                cur = poseidon2(env, &mut sponge, &[node, &cur]);
            }
        }
        out.push(cur);
    }
    out
}

#[cfg(unix)]
fn write_private(path: &str, body: &str) {
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .expect("create Prover.toml (it must not exist yet)");
    f.write_all(body.as_bytes()).expect("write Prover.toml");
}

#[cfg(not(unix))]
fn write_private(path: &str, body: &str) {
    std::fs::write(path, body).expect("write Prover.toml");
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    let h = |s: &str| parse_hex32(&env, s);
    match a.first().map(String::as_str) {
        Some("leaf") if a.len() == 1 => {
            let input = stdin_lines();
            assert_eq!(input.len(), 3, "stdin: nullifier, secret, wasm_hash");
            println!(
                "{}",
                hex32(&leaf(&env, &h(&input[0]), &h(&input[1]), &h(&input[2])))
            );
        }
        Some("prover") if a.len() == 6 => {
            let input = stdin_lines();
            assert!(input.len() >= 3, "stdin: nullifier, secret, leaf...");
            let index: u32 = a[2].parse().expect("index");
            let leaves: Vec<_> = input[2..].iter().map(|s| h(s)).collect();
            let (toml, root, nf) = prover_toml(
                &env,
                &leaves,
                index,
                &h(&input[0]),
                &h(&input[1]),
                &Address::from_str(&env, &a[3]),
                &Address::from_str(&env, &a[4]),
                &h(&a[5]),
            );
            write_private(&a[1], &toml);
            println!("root {}\nnullifier_hash {}", hex32(&root), hex32(&nf));
        }
        Some("roots") if a.len() == 1 => {
            let leaves: Vec<_> = stdin_lines().iter().map(|s| h(s)).collect();
            let mut out = std::io::BufWriter::new(std::io::stdout().lock());
            for r in roots(&env, &leaves) {
                writeln!(out, "{}", hex32(&r)).expect("write stdout");
            }
        }
        _ => {
            eprintln!("usage: zkwit leaf                 (stdin: nullifier, secret, wasm_hash)");
            eprintln!("       zkwit prover <out.toml> <index> <recipient> <tripwire> <wasm_hash>");
            eprintln!("                                  (stdin: nullifier, secret, leaf...)");
            eprintln!("       zkwit roots                (stdin: leaf...)");
            std::process::exit(2);
        }
    }
}
