//! Witness tool for real claims, with the contract's own hashing.
//!
//!   zkwit leaf <nullifier> <secret> <wasm_hash>
//!       prints the leaf to commit
//!   zkwit prover <out.toml> <index> <nullifier> <secret> <recipient> <tripwire> <wasm_hash> <leaf>...
//!       writes Prover.toml for the leaf at <index>, prints root and nullifier hash
//!
//! Field values are 32-byte hex; addresses are strkeys (G or C).

#[path = "../tests/common/mod.rs"]
mod common;

use common::*;
use soroban_sdk::{Address, Env};

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let env = Env::default();
    let h = |s: &str| parse_hex32(&env, s);
    match a.first().map(String::as_str) {
        Some("leaf") if a.len() == 4 => {
            println!("{}", hex32(&leaf(&env, &h(&a[1]), &h(&a[2]), &h(&a[3]))));
        }
        Some("prover") if a.len() >= 9 => {
            let index: u32 = a[2].parse().expect("index");
            let leaves: Vec<_> = a[8..].iter().map(|s| h(s)).collect();
            let (toml, root, nf) = prover_toml(
                &env,
                &leaves,
                index,
                &h(&a[3]),
                &h(&a[4]),
                &Address::from_str(&env, &a[5]),
                &Address::from_str(&env, &a[6]),
                &h(&a[7]),
            );
            std::fs::write(&a[1], toml).expect("write Prover.toml");
            println!("root {}\nnullifier_hash {}", hex32(&root), hex32(&nf));
        }
        _ => {
            eprintln!("usage: zkwit leaf <nullifier> <secret> <wasm_hash>");
            eprintln!("       zkwit prover <out.toml> <index> <nullifier> <secret> <recipient> <tripwire> <wasm_hash> <leaf>...");
            std::process::exit(2);
        }
    }
}
