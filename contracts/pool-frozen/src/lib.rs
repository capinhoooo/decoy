#![no_std]
//! Frozen build, same storage layout: swap and deposit refuse, withdraw stays open and correct.

use pool_core::{PoolError, WithdrawMode};
use soroban_sdk::{contract, contractimpl, Address, Env, U256};

#[contract]
pub struct Pool;

#[contractimpl]
impl Pool {
    pub fn __constructor(env: Env, token_a: Address, token_b: Address) {
        pool_core::init(&env, token_a, token_b);
    }

    pub fn deposit(
        env: Env,
        to: Address,
        amount_a: i128,
        amount_b: i128,
        min_shares: i128,
    ) -> Result<i128, PoolError> {
        let _ = (env, to, amount_a, amount_b, min_shares);
        Err(PoolError::EnforcedPause)
    }

    pub fn swap(
        env: Env,
        trader: Address,
        a_for_b: bool,
        amount_in: i128,
        min_out: i128,
    ) -> Result<i128, PoolError> {
        let _ = (env, trader, a_for_b, amount_in, min_out);
        Err(PoolError::EnforcedPause)
    }

    pub fn withdraw(env: Env, to: Address, shares: i128) -> Result<(i128, i128), PoolError> {
        pool_core::withdraw(&env, to, shares, WithdrawMode::Floor)
    }

    /// (reserve_a, reserve_b, total_shares)
    pub fn state(env: Env) -> (i128, i128, i128) {
        pool_core::state(&env)
    }

    pub fn tokens(env: Env) -> (Address, Address) {
        pool_core::tokens(&env)
    }

    pub fn shares(env: Env, who: Address) -> i128 {
        pool_core::shares_of(&env, &who)
    }

    /// Decoy health: value per share as `(num, den)`, which must never fall.
    pub fn decoy_health(env: Env) -> (U256, U256) {
        pool_core::health(&env, pool_core::state(&env))
    }

    /// OpenZeppelin Pausable read. Flips for the whole fleet when the tag is repointed.
    pub fn paused(_env: Env) -> bool {
        true
    }

    pub fn version(_env: Env) -> u32 {
        99
    }
}
