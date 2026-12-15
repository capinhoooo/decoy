#![no_std]
//! Test fixture with the Stellar Registry's read ABI:
//! `fetch_hash(wasm_name: String, version: Option<String>) -> Result<BytesN<32>, Error>`.
//! Keyed on the exact version string, like the real registry. Never deployed.

use soroban_sdk::{contract, contracterror, contractimpl, BytesN, Env, String};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RegError {
    NotFound = 1,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// Unauthenticated on purpose: test fixture only.
    pub fn publish(env: Env, wasm_name: String, version: String, hash: BytesN<32>) {
        env.storage().persistent().set(&(wasm_name, version), &hash);
    }

    pub fn fetch_hash(
        env: Env,
        wasm_name: String,
        version: Option<String>,
    ) -> Result<BytesN<32>, RegError> {
        let v = version.ok_or(RegError::NotFound)?;
        env.storage()
            .persistent()
            .get(&(wasm_name, v))
            .ok_or(RegError::NotFound)
    }
}
