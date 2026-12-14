#![no_std]
//! Shared storage layout, errors and logic for every pool build (v1, v2, frozen).
//!
//! The builds differ only in how `withdraw` computes payouts, so a tag repoint
//! between them never needs a storage migration.

use soroban_sdk::{contracterror, contracttype, token, Address, Env, U256};

/// Storage keys. Identical across all pool builds by construction.
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    TokenA,
    TokenB,
    ReserveA,
    ReserveB,
    TotalShares,
    Shares(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PoolError {
    Slippage = 2,
    ZeroAmount = 3,
    Insufficient = 4,
    TooLarge = 5,
    /// Same code as OpenZeppelin Pausable's `EnforcedPause`, so OZ-aware tools read it.
    EnforcedPause = 1000,
}

/// How `withdraw` computes payouts.
#[derive(Copy, Clone)]
pub enum WithdrawMode {
    /// Correct: `floor(shares * r / S)`.
    Floor,
    /// Planted bug: burns shares before dividing, `shares * r / (S - shares)`.
    BurnFirst,
}

/// (reserve_a, reserve_b, total_shares)
pub type Snap = (i128, i128, i128);

/// Every reserve and the share supply stay below 2^63, so health products fit
/// in 256 bits. Multiplications that can exceed i128 are checked.
pub const MAX_AMOUNT: i128 = 1 << 63;

/// Shares locked forever by the first deposit (Uniswap V2 pattern). Supply can
/// never return to zero, so value per share cannot be reset by an exit and a
/// re-deposit at another ratio: a fall in health always means value left the pool.
pub const MIN_LIQUIDITY: i128 = 1_000;

const DAY_LEDGERS: u32 = 17_280;
/// Same bounded policy as tripwire: rent is paid as time passes, never months ahead.
const SHARES_TTL_THRESHOLD: u32 = DAY_LEDGERS;
const SHARES_TTL_EXTEND: u32 = 7 * DAY_LEDGERS;

