#![no_std]
//! Tripwire: owns the CAP-85 executable tag of a pool fleet, holds the bounty,
//! and turns a proven exploit of the decoy pool into a fleet-wide freeze.
//!
//! Every pool is deployed with `ContractExecutable::ExternalRef(tripwire, tag)`,
//! so one `executable_refs().set` repoints the whole fleet. The host resolves the
//! tag on every call, so a freeze binds all later calls, even in the same tx.
//!
//! Pools are generic: tripwire only reads `decoy_health() -> (num, den)`, value
//! per share, which must never fall. Owner functions follow OpenZeppelin Ownable.

use pool_core::{fell, Health};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contractmeta, contracttype,
    panic_with_error, symbol_short, token, vec, xdr::ToXdr, Address, Bytes, BytesN,
    ContractExecutable, ContractExecutableRef, Env, Executable, IntoVal, String, Symbol, Val, Vec,
    U256,
};

contractmeta!(
    key = "desc",
    val = "Decoy tripwire: an exploit proven on the decoy pays the hunter and freezes the CAP-85 fleet in one tx"
);

/// Fleet size cap. `claim` reads every pool twice; 16 pools stay far below the
/// 400M instruction limit (about 1M instructions per pool measured).
pub const MAX_FLEET: u32 = 16;
/// A commitment must be at least this many ledgers old before it can be revealed.
pub const REVEAL_DELAY: u32 = 1;

const DAY_LEDGERS: u32 = 17_280;
/// Extend only when under a day remains, and only to a week (the minimum
/// persistent TTL). Rent scales with network state size; extending to
/// `max_ttl()` would prepay months of rent for the code entries in one call.
/// The keeper's `bump` every few hours keeps everything alive.
const TTL_THRESHOLD: u32 = DAY_LEDGERS;
const TTL_TARGET: u32 = 7 * DAY_LEDGERS;
const COMMIT_TTL: u32 = DAY_LEDGERS;
/// Upper bound on the patch timelock, so `eta` math cannot overflow.
const MAX_PATCH_DELAY_SECS: u64 = 30 * 86_400;

#[contracttype]
#[derive(Clone)]
enum Key {
    Owner,
    PendingOwner,
    Sentinel,
    Config,
    Fleet,
    Status,
    Pending,
    Ckpt(Address),
    Commit(BytesN<32>),
    /// The hunter who committed first to an exploit wasm hash.
    FirstFor(BytesN<32>),
}

/// Immutable after construction. `frozen_hash` is the only hash `claim` and
/// `trip_breach` can ever set, so neither path can be used to hijack the fleet.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub tag: String,
    pub frozen_hash: BytesN<32>,
    pub bounty_token: Address,
    pub bounty: i128,
    pub patch_delay_secs: u64,
    pub registry: Address,
    pub registry_name: String,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Reason {
    /// A hunter proved an exploit on the decoy.
    Claimed(Address),
    /// A production pool fell below its checkpoint.
    Breach(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Armed,
    Frozen(Reason, u32),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pending {
    pub hash: BytesN<32>,
    pub version: String,
    pub eta: u64,
}

