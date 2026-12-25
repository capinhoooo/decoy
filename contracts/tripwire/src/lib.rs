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
    ContractExecutable, ContractExecutableRef, Env, Executable, IntoVal, MuxedAddress, String,
    Symbol, Val, Vec, U256,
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

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum TripError {
    NotArmed = 1,
    NotIdentical = 2,
    ProductionAlreadyBreached = 3,
    NotBreached = 4,
    GreedyExploit = 5,
    NotInFleet = 6,
    NoBreach = 7,
    TooEarly = 8,
    UnpublishedWasm = 9,
    BountyUnfunded = 10,
    NoPending = 11,
    FleetFull = 12,
    NoCommit = 13,
    CommitTooFresh = 14,
    InvalidConfig = 15,
    EmptyFleet = 17,
    NotFirstCommit = 18,
    NotWasmExploit = 19,
    // OpenZeppelin role-transfer codes.
    NoPendingTransfer = 2200,
    InvalidLiveUntilLedger = 2201,
    TransferExpired = 2203,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FleetDeployed {
    pub pools: Vec<Address>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DecoyRotated {
    pub old: Address,
    pub new: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Committed {
    #[topic]
    pub commitment: BytesN<32>,
    pub ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub hunter: Address,
    pub exploit: Address,
    pub decoy: Address,
    pub bounty: i128,
    /// Where the bounty went, and its muxed id when paid to an M or W address (CAP-84).
    pub paid_to: Address,
    pub paid_to_id: Option<u64>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FleetFrozen {
    pub reason: Reason,
    pub frozen_hash: BytesN<32>,
    pub ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatchProposed {
    pub hash: BytesN<32>,
    pub version: String,
    pub eta: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatchCancelled {
    pub hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PatchApplied {
    pub hash: BytesN<32>,
    pub version: String,
}

/// OpenZeppelin Ownable event, same name and fields.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnershipTransfer {
    pub old_owner: Address,
    pub new_owner: Address,
    pub live_until_ledger: u32,
}

/// OpenZeppelin Ownable event, same name and fields.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnershipTransferCompleted {
    pub new_owner: Address,
}

#[contract]
pub struct Tripwire;

fn config(env: &Env) -> Config {
    env.storage().instance().get(&Key::Config).expect("config")
}

fn owner(env: &Env) -> Address {
    env.storage().instance().get(&Key::Owner).expect("owner")
}

fn fleet_of(env: &Env) -> Vec<Address> {
    env.storage()
        .instance()
        .get(&Key::Fleet)
        .unwrap_or(Vec::new(env))
}

fn status_of(env: &Env) -> Status {
    env.storage().instance().get(&Key::Status).expect("status")
}

/// The claim checks shared by `claim` and `claim_to`.
fn settle(env: &Env, hunter: Address, exploit: Address, salt: BytesN<32>, to: MuxedAddress) {
    hunter.require_auth();
    require_armed(env);
    let c = commitment(env, &hunter, &exploit, &salt);
    let key = Key::Commit(c.clone());
    let at: u32 = match env.storage().temporary().get(&key) {
        Some(l) => l,
        None => panic_with_error!(env, TripError::NoCommit),
    };
    if env.ledger().sequence() < at + REVEAL_DELAY {
        panic_with_error!(env, TripError::CommitTooFresh);
    }
    let wasm = match exploit.executable() {
        Some(Executable::Wasm(h)) => h,
        _ => panic_with_error!(env, TripError::NotWasmExploit),
    };
    let first = Key::FirstFor(wasm);
    if env.storage().temporary().get::<_, Address>(&first) != Some(hunter.clone()) {
        panic_with_error!(env, TripError::NotFirstCommit);
    }
    let cfg = config(env);
    let me = env.current_contract_address();
    let bt = token::Client::new(env, &cfg.bounty_token);
    if bt.balance(&me) < cfg.bounty {
        panic_with_error!(env, TripError::BountyUnfunded);
    }
    if !identical(env) {
        panic_with_error!(env, TripError::NotIdentical);
    }
    let fleet = fleet_of(env);
    let decoy = match fleet.get(0) {
        Some(d) => d,
        None => panic_with_error!(env, TripError::EmptyFleet),
    };
    let mut pre: Vec<Health> = Vec::new(env);
    for (i, p) in fleet.iter().enumerate() {
        let now = health_of(env, &p);
        if i > 0 && fell(&now, &ckpt(env, &p)) {
            panic_with_error!(env, TripError::ProductionAlreadyBreached);
        }
        pre.push_back(now);
    }

    // The host forbids re-entry, so the exploit cannot call back into tripwire.
    env.invoke_contract::<()>(
        &exploit,
        &symbol_short!("run"),
        vec![env, decoy.into_val(env)],
    );

    for (i, p) in fleet.iter().enumerate() {
        let before = pre.get(i as u32).expect("snapshot");
        let hit = fell(&health_of(env, &p), &before);
        if i == 0 && !hit {
            panic_with_error!(env, TripError::NotBreached);
        }
        if i > 0 && hit {
            panic_with_error!(env, TripError::GreedyExploit);
        }
    }

    env.storage().temporary().remove(&key);
    env.storage().temporary().remove(&first);
    freeze(env, Reason::Claimed(hunter.clone()));
    bt.transfer(&me, &to, &cfg.bounty);
    extend_instance(env);
    Claimed {
        hunter,
        exploit,
        decoy,
        bounty: cfg.bounty,
        paid_to: to.address(),
        paid_to_id: to.id(),
    }
    .publish(env);
}

fn ttl_window(env: &Env) -> (u32, u32) {
    let to = TTL_TARGET.min(env.storage().max_ttl());
    (TTL_THRESHOLD.min(to), to)
}

/// Instance (and its code) plus the tag entry. If the tag entry is archived,
/// no pool on it can be called at all, so every hot path keeps it alive.
fn extend_instance(env: &Env) {
    let (threshold, to) = ttl_window(env);
    env.storage().instance().extend_ttl(threshold, to);
    env.executable_refs()
        .extend_ttl(&config(env).tag, threshold, to);
}

fn health_of(env: &Env, pool: &Address) -> Health {
    env.invoke_contract(pool, &Symbol::new(env, "decoy_health"), Vec::new(env))
}

fn ckpt(env: &Env, pool: &Address) -> Health {
    env.storage()
        .persistent()
        .get(&Key::Ckpt(pool.clone()))
        .unwrap_or((U256::from_u32(env, 0), U256::from_u32(env, 0)))
}

fn set_ckpt(env: &Env, pool: &Address, snap: &Health) {
    let key = Key::Ckpt(pool.clone());
    let p = env.storage().persistent();
    let (threshold, to) = ttl_window(env);
    p.set(&key, snap);
    p.extend_ttl(&key, threshold, to);
}

fn require_armed(env: &Env) {
    if status_of(env) != Status::Armed {
        panic_with_error!(env, TripError::NotArmed);
    }
}

fn require_member(env: &Env, pool: &Address) {
    if !fleet_of(env).contains(pool) {
        panic_with_error!(env, TripError::NotInFleet);
    }
}

/// Repoints the tag to the frozen build. Must be the last step that touches pools.
fn freeze(env: &Env, reason: Reason) {
    let cfg = config(env);
    env.executable_refs().set(&cfg.tag, &cfg.frozen_hash);
    let ledger = env.ledger().sequence();
    env.storage()
        .instance()
        .set(&Key::Status, &Status::Frozen(reason.clone(), ledger));
    FleetFrozen {
        reason,
        frozen_hash: cfg.frozen_hash,
        ledger,
    }
    .publish(env);
}

/// Defense in depth: every member resolves to the tag's current hash. The real
/// "follows the tag" proof is the instance entry, read off-chain by `verify`.
fn identical(env: &Env) -> bool {
    let want = match env.executable_refs().get(&config(env).tag) {
        Some(h) => Executable::Wasm(h),
        None => return false,
    };
    fleet_of(env)
        .iter()
        .all(|p| p.executable() == Some(want.clone()))
}

/// The commitment a hunter publishes before deploying the exploit.
fn commitment(env: &Env, hunter: &Address, exploit: &Address, salt: &BytesN<32>) -> BytesN<32> {
    let mut b = Bytes::new(env);
    b.append(&hunter.clone().to_xdr(env));
    b.append(&exploit.clone().to_xdr(env));
    b.append(&salt.clone().into());
    env.crypto().sha256(&b).into()
}

/// Stellar Registry `fetch_hash(wasm_name, Some(version))`. Any failure reads as unpublished.
fn published_hash(env: &Env, cfg: &Config, version: &String) -> Option<BytesN<32>> {
    let args: Vec<Val> = vec![
        env,
        cfg.registry_name.into_val(env),
        Some(version.clone()).into_val(env),
    ];
    match env.try_invoke_contract::<BytesN<32>, soroban_sdk::Error>(
        &cfg.registry,
        &Symbol::new(env, "fetch_hash"),
        args,
    ) {
        Ok(Ok(h)) => Some(h),
        _ => None,
    }
}

#[contractimpl]
impl Tripwire {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        env: Env,
        owner: Address,
        tag: String,
        live_hash: BytesN<32>,
        frozen_hash: BytesN<32>,
        bounty_token: Address,
        bounty: i128,
        patch_delay_secs: u64,
        registry: Address,
        registry_name: String,
    ) {
        if bounty <= 0 || live_hash == frozen_hash || patch_delay_secs > MAX_PATCH_DELAY_SECS {
            panic_with_error!(&env, TripError::InvalidConfig);
        }
        env.executable_refs().set(&tag, &live_hash);
        // Nothing runs the frozen build until a freeze, so nothing would keep its
        // code alive. Archived, the freeze would need an automatic restore (CAP-66):
        // only via RPC simulation, at restore rent, at the worst moment. This
        // plain-Wasm instance exists so `bump` keeps that code entry live instead.
        let me = env.current_contract_address();
        let sentinel = env
            .deployer()
            .with_current_contract(
                env.crypto()
                    .sha256(&Bytes::from_slice(&env, b"frozen-sentinel")),
            )
            .deploy_contract(
                ContractExecutable::Wasm(frozen_hash.clone()),
                (me.clone(), me),
            );
        let s = env.storage().instance();
        s.set(&Key::Owner, &owner);
        s.set(&Key::Sentinel, &sentinel);
        s.set(
            &Key::Config,
            &Config {
                tag,
                frozen_hash,
                bounty_token,
                bounty,
                patch_delay_secs,
                registry,
                registry_name,
            },
        );
        s.set(&Key::Status, &Status::Armed);
        extend_instance(&env);
    }

    /// Owner. Deploys `n` pools on the tag; the first pool ever deployed is the decoy.
    /// `init_args` go to each pool's constructor unchanged, so any protocol's pool
    /// can form a fleet (`(token_a, token_b)` for the reference AMM).
    pub fn deploy_fleet(
        env: Env,
        n: u32,
        init_args: Vec<Val>,
        salt_base: BytesN<32>,
    ) -> Vec<Address> {
        owner(&env).require_auth();
        require_armed(&env);
        let mut fleet = fleet_of(&env);
        if n == 0 || fleet.len().saturating_add(n) > MAX_FLEET {
            panic_with_error!(&env, TripError::FleetFull);
        }
        let me = env.current_contract_address();
        let tag = config(&env).tag;
        let mut added = Vec::new(&env);
        for i in 0..n {
            let mut seed = Bytes::from(salt_base.clone());
            seed.extend_from_array(&(fleet.len() + i).to_be_bytes());
            let salt: BytesN<32> = env.crypto().sha256(&seed).into();
            let pool = env.deployer().with_current_contract(salt).deploy_contract(
                ContractExecutable::ExternalRef(ContractExecutableRef {
                    owner: me.clone(),
                    tag: tag.clone(),
                }),
                init_args.clone(),
            );
            added.push_back(pool);
        }
        fleet.append(&added);
        env.storage().instance().set(&Key::Fleet, &fleet);
        extend_instance(&env);
        FleetDeployed {
            pools: added.clone(),
        }
        .publish(&env);
        added
    }

    /// Owner, while armed. Replaces the decoy (fleet index 0) with a fresh pool on
    /// the tag. A claimed decoy is drained for good, so re-arming after a patch
    /// needs a new one. The old decoy leaves the fleet; its LPs can still withdraw.
    pub fn rotate_decoy(env: Env, init_args: Vec<Val>, salt: BytesN<32>) -> Address {
        owner(&env).require_auth();
        require_armed(&env);
        let mut fleet = fleet_of(&env);
        if fleet.is_empty() {
            panic_with_error!(&env, TripError::EmptyFleet);
        }
        let old = fleet.get(0).expect("decoy");
        let decoy = env.deployer().with_current_contract(salt).deploy_contract(
            ContractExecutable::ExternalRef(ContractExecutableRef {
                owner: env.current_contract_address(),
                tag: config(&env).tag,
            }),
            init_args,
        );
        fleet.set(0, decoy.clone());
        env.storage().instance().set(&Key::Fleet, &fleet);
        env.storage().persistent().remove(&Key::Ckpt(old.clone()));
        extend_instance(&env);
        DecoyRotated {
            old,
            new: decoy.clone(),
        }
        .publish(&env);
        decoy
    }

    /// Permissionless. Raises a pool's checkpoint to its current state; never lowers it.
    pub fn poke(env: Env, pool: Address) {
        require_member(&env, &pool);
        let now = health_of(&env, &pool);
        // An empty pool has no value per share; recording (_, 0) would erase a live checkpoint.
        if now.1 != U256::from_u32(&env, 0) && !fell(&now, &ckpt(&env, &pool)) {
            set_ckpt(&env, &pool, &now);
        }
        extend_instance(&env);
    }

    /// Step 1 of a claim. Publishes `sha256(xdr(hunter) || xdr(exploit) || salt)`
    /// and the exploit's wasm hash before the exploit exists on chain. Only the
    /// hunter who committed first to a wasm hash can claim with it, so neither
    /// reusing a hunter's deployed exploit nor redeploying the same wasm helps a
    /// copier. The hunter can still retry with new instances of its own wasm.
    pub fn commit(env: Env, hunter: Address, commitment: BytesN<32>, wasm_hash: BytesN<32>) {
        hunter.require_auth();
        let t = env.storage().temporary();
        let key = Key::Commit(commitment.clone());
        // The first commit wins; re-committing cannot reset its age.
        if t.has(&key) {
            return;
        }
        t.set(&key, &env.ledger().sequence());
        t.extend_ttl(&key, COMMIT_TTL, COMMIT_TTL);
        let first = Key::FirstFor(wasm_hash);
        if !t.has(&first) {
            t.set(&first, &hunter);
            t.extend_ttl(&first, COMMIT_TTL, COMMIT_TTL);
        }
        Committed {
            commitment,
            ledger: env.ledger().sequence(),
        }
        .publish(&env);
    }

    /// Step 2. Runs `exploit.run(decoy)`. Pays the bounty and freezes the fleet only
    /// if the decoy's invariant breaks and every production pool's holds.
    pub fn claim(env: Env, hunter: Address, exploit: Address, salt: BytesN<32>) {
        let to = MuxedAddress::from(hunter.clone());
        settle(&env, hunter, exploit, salt, to);
    }

    /// `claim`, paying the bounty to `to`: any G, M, C or W address (CAP-84), such as
    /// an exchange deposit address. `to` is covered by the hunter's signature, so a
    /// front-runner cannot redirect it, and it is not part of the commitment.
    pub fn claim_to(
        env: Env,
        hunter: Address,
        exploit: Address,
        salt: BytesN<32>,
        to: MuxedAddress,
    ) {
        settle(&env, hunter, exploit, salt, to);
    }

    /// Permissionless. Freezes the fleet if `pool` sits below its checkpoint.
    /// No auth: the on-chain state is the authorization.
    pub fn trip_breach(env: Env, pool: Address) {
        require_armed(&env);
        require_member(&env, &pool);
        if !fell(&health_of(&env, &pool), &ckpt(&env, &pool)) {
            panic_with_error!(&env, TripError::NoBreach);
        }
        freeze(&env, Reason::Breach(pool));
        extend_instance(&env);
    }

    /// Owner. Queues `new_hash` behind the timelock. `version` must match the
    /// Stellar Registry entry that `apply_patch` will check.
    pub fn propose_patch(env: Env, new_hash: BytesN<32>, version: String) {
        owner(&env).require_auth();
        let cfg = config(&env);
        let eta = env
            .ledger()
            .timestamp()
            .saturating_add(cfg.patch_delay_secs);
        env.storage().instance().set(
            &Key::Pending,
            &Pending {
                hash: new_hash.clone(),
                version: version.clone(),
                eta,
            },
        );
        extend_instance(&env);
        PatchProposed {
            hash: new_hash,
            version,
            eta,
        }
        .publish(&env);
    }

    /// Owner. Drops the queued patch.
    pub fn cancel_patch(env: Env) {
        owner(&env).require_auth();
        let s = env.storage().instance();
        let p: Pending = match s.get(&Key::Pending) {
            Some(p) => p,
            None => panic_with_error!(&env, TripError::NoPending),
        };
        s.remove(&Key::Pending);
        extend_instance(&env);
        PatchCancelled { hash: p.hash }.publish(&env);
    }

    /// Permissionless after the timelock. Applies only a hash the Stellar Registry
    /// publishes under the configured name and the exact proposed version, then
    /// re-checkpoints every pool and re-arms.
    pub fn apply_patch(env: Env) {
        let s = env.storage().instance();
        let p: Pending = match s.get(&Key::Pending) {
            Some(p) => p,
            None => panic_with_error!(&env, TripError::NoPending),
        };
        if env.ledger().timestamp() < p.eta {
            panic_with_error!(&env, TripError::TooEarly);
        }
        let cfg = config(&env);
        if published_hash(&env, &cfg, &p.version) != Some(p.hash.clone()) {
            panic_with_error!(&env, TripError::UnpublishedWasm);
        }
        // Re-checkpointing an armed fleet would hide a breach nobody tripped yet.
        if status_of(&env) == Status::Armed {
            for pool in fleet_of(&env).iter() {
                if fell(&health_of(&env, &pool), &ckpt(&env, &pool)) {
                    panic_with_error!(&env, TripError::ProductionAlreadyBreached);
                }
            }
        }
        env.executable_refs().set(&cfg.tag, &p.hash);
        for pool in fleet_of(&env).iter() {
            let now = health_of(&env, &pool);
            set_ckpt(&env, &pool, &now);
        }
        s.remove(&Key::Pending);
        s.set(&Key::Status, &Status::Armed);
        extend_instance(&env);
        PatchApplied {
            hash: p.hash,
            version: p.version,
        }
        .publish(&env);
    }

    /// OpenZeppelin Ownable, step 1. The pending owner must accept by
    /// `live_until_ledger`; passing 0 cancels a pending transfer. There is no
    /// `renounce_ownership`: without an owner no patch could re-arm a frozen fleet.
    pub fn transfer_ownership(env: Env, new_owner: Address, live_until_ledger: u32) {
        let old_owner = owner(&env);
        old_owner.require_auth();
        let t = env.storage().temporary();
        if live_until_ledger == 0 {
            t.remove(&Key::PendingOwner);
            OwnershipTransfer {
                old_owner,
                new_owner,
                live_until_ledger,
            }
            .publish(&env);
            return;
        }
        let now = env.ledger().sequence();
        if live_until_ledger < now || live_until_ledger - now > env.storage().max_ttl() {
            panic_with_error!(&env, TripError::InvalidLiveUntilLedger);
        }
        t.set(&Key::PendingOwner, &(new_owner.clone(), live_until_ledger));
        let ttl = live_until_ledger - now;
        t.extend_ttl(&Key::PendingOwner, ttl, ttl);
        extend_instance(&env);
        OwnershipTransfer {
            old_owner,
            new_owner,
            live_until_ledger,
        }
        .publish(&env);
    }

    /// OpenZeppelin Ownable, step 2: the new owner proves control of its key.
    pub fn accept_ownership(env: Env) {
        let t = env.storage().temporary();
        let (next, until): (Address, u32) = match t.get(&Key::PendingOwner) {
            Some(p) => p,
            None => panic_with_error!(&env, TripError::NoPendingTransfer),
        };
        if env.ledger().sequence() > until {
            panic_with_error!(&env, TripError::TransferExpired);
        }
        next.require_auth();
        env.storage().instance().set(&Key::Owner, &next);
        t.remove(&Key::PendingOwner);
        extend_instance(&env);
        OwnershipTransferCompleted { new_owner: next }.publish(&env);
    }

    /// Permissionless keepalive: tripwire instance, the tag entry, every pool's
    /// instance and code, and every checkpoint.
    pub fn bump(env: Env) {
        extend_instance(&env);
        let (threshold, to) = ttl_window(&env);
        let sentinel: Address = env
            .storage()
            .instance()
            .get(&Key::Sentinel)
            .expect("sentinel");
        env.deployer().extend_ttl(sentinel, threshold, to);
        let p = env.storage().persistent();
        for pool in fleet_of(&env).iter() {
            env.deployer().extend_ttl(pool.clone(), threshold, to);
            let key = Key::Ckpt(pool);
            if p.has(&key) {
                p.extend_ttl(&key, threshold, to);
            }
        }
    }

    /// The commitment `claim` will look for. Lets clients compute it without
    /// re-implementing the XDR layout.
    pub fn commitment_of(
        env: Env,
        hunter: Address,
        exploit: Address,
        salt: BytesN<32>,
    ) -> BytesN<32> {
        commitment(&env, &hunter, &exploit, &salt)
    }

    /// Ledger at which `commitment` was recorded, if it is still live.
    pub fn committed_at(env: Env, commitment: BytesN<32>) -> Option<u32> {
        env.storage().temporary().get(&Key::Commit(commitment))
    }

    /// Whether `pool` is below its checkpoint right now (what `trip_breach` checks).
    pub fn is_breached(env: Env, pool: Address) -> bool {
        require_member(&env, &pool);
        fell(&health_of(&env, &pool), &ckpt(&env, &pool))
    }

    /// Last recorded `decoy_health` of `pool`: `(num, den)`.
    pub fn checkpoint(env: Env, pool: Address) -> (U256, U256) {
        ckpt(&env, &pool)
    }

    /// Plain-Wasm instance of the frozen build whose code `bump` keeps alive.
    pub fn sentinel(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Key::Sentinel)
            .expect("sentinel")
    }

    /// `version()` of every pool, as each resolves through the tag right now.
    pub fn versions(env: Env) -> Vec<u32> {
        let v = symbol_short!("version");
        let mut out = Vec::new(&env);
        for p in fleet_of(&env).iter() {
            // 0 for a pool that cannot answer (archived), instead of failing the whole read.
            let r = env.try_invoke_contract::<u32, soroban_sdk::Error>(&p, &v, Vec::new(&env));
            out.push_back(match r {
                Ok(Ok(x)) => x,
                _ => 0,
            });
        }
        out
    }

    pub fn identical(env: Env) -> bool {
        identical(&env)
    }

    pub fn tag_hash(env: Env) -> Option<BytesN<32>> {
        env.executable_refs().get(&config(&env).tag)
    }

    /// The only source of fleet membership: anyone can deploy onto a tag.
    pub fn fleet(env: Env) -> Vec<Address> {
        fleet_of(&env)
    }

    pub fn status(env: Env) -> Status {
        status_of(&env)
    }

    pub fn pending(env: Env) -> Option<Pending> {
        env.storage().instance().get(&Key::Pending)
    }

    pub fn config(env: Env) -> Config {
        config(&env)
    }

    /// OpenZeppelin Ownable read.
    pub fn get_owner(env: Env) -> Option<Address> {
        env.storage().instance().get(&Key::Owner)
    }
}
