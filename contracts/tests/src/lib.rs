//! Integration tests against the real wasm built by `stellar contract build`.
//! Run `bun run test:contracts` (or build first, then `cargo test`).
#![cfg(test)]
#![allow(clippy::inconsistent_digit_grouping)]
extern crate std;

mod admin;
mod claim;
mod fleet;
mod generic;
mod invariant;
mod patch;
mod ttl;

use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal, String,
};

#[allow(clippy::too_many_arguments)]
pub mod tripwire {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/tripwire.wasm");
}
pub mod pool {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/pool_v1.wasm");
}
pub mod exploit {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/exploit_demo.wasm");
}
pub mod greedy {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/exploit_greedy.wasm");
}
pub mod fixtures {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/test_exploits.wasm");
}
pub mod registry {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/registry_mock.wasm");
}

pub const POOL_V1: &[u8] = include_bytes!("../../target/wasm32v1-none/release/pool_v1.wasm");
pub const POOL_V2: &[u8] = include_bytes!("../../target/wasm32v1-none/release/pool_v2.wasm");
pub const POOL_FROZEN: &[u8] =
    include_bytes!("../../target/wasm32v1-none/release/pool_frozen.wasm");

pub const REG_NAME: &str = "decoy-pool";
pub const BOUNTY: i128 = 5_000_0000000;
/// Decoy liquidity: 1,000 A and 2,000 B at 7 decimals. Production pools hold 10x.
pub const DECOY_A: i128 = 1_000_0000000;
pub const DECOY_B: i128 = 2_000_0000000;
pub const PROD_MULT: i128 = 10;
pub const DELAY: u64 = 3_600;

pub type TryRes<T> = Result<
    Result<T, soroban_sdk::ConversionError>,
    Result<soroban_sdk::Error, soroban_sdk::InvokeError>,
>;

/// Wasm hash a deployed exploit runs, as `commit` expects it.
pub fn wasm_of(exploit: &Address) -> BytesN<32> {
    match exploit.executable() {
        Some(soroban_sdk::Executable::Wasm(h)) => h,
        _ => panic!("not a wasm contract"),
    }
}

pub fn trip_err<T>(e: tripwire::TripError) -> TryRes<T> {
    Err(Ok(soroban_sdk::Error::from_contract_error(e as u32)))
}

#[derive(Clone, Copy, PartialEq)]
pub enum Live {
    V1,
    V2,
}

pub struct Hashes {
    pub v1: BytesN<32>,
    pub v2: BytesN<32>,
    pub frozen: BytesN<32>,
}

pub struct Fx {
    pub env: Env,
    pub admin: Address,
    pub tw: Address,
    pub reg: Address,
    pub ta: Address,
    pub tb: Address,
    pub bt: Address,
    pub h: Hashes,
    pub fleet: std::vec::Vec<Address>,
    pub lp: Address,
}

