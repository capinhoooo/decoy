//! Writes zk/anon_claim/Prover.toml for the sample claim in tests/common.

#[path = "../tests/common/mod.rs"]
mod common;

use common::*;
use soroban_sdk::Env;

fn main() {
    let env = Env::default();
    let (nf, secret) = hunter_note(&env);
    let (toml, _, _) = prover_toml(
        &env,
        &leaves(&env),
        HUNTER_INDEX,
        &nf,
        &secret,
        &recipient(&env),
        &tripwire(&env),
        &exploit_hash(&env),
    );
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../anon_claim/Prover.toml");
    std::fs::write(path, toml).expect("write Prover.toml");
    println!("wrote {path}");
}
