#![no_std]

//! Anonymous hunter for an unchanged Decoy tripwire. Hunters commit Poseidon2 notes
//! into an incremental Merkle tree. The claimer commits to the tripwire as the hunter,
//! deploys the exploit itself, and on a valid ZK UltraHonk proof calls
//! `tripwire.claim_to(claimer, exploit, salt, recipient)`: the tripwire runs the
//! exploit, freezes the fleet and pays the recipient. The claimer never holds funds.

use soroban_poseidon::{Field as PoseidonField, Poseidon2Sponge};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, crypto::bn254::Bn254Fr,
    vec, xdr::ToXdr, Address, Bytes, BytesN, ContractExecutable, Env, IntoVal, MuxedAddress,
    Symbol, Vec, U256,
};
use ultrahonk_soroban_verifier::{Flavour, UltraHonkVerifier};

/// Merkle tree depth; must match `DEPTH` in zk/anon_claim/src/main.nr.
pub const DEPTH: u32 = 20;
/// root, nullifier_hash, recipient, tripwire, wasm_hi, wasm_lo.
pub const PUBLIC_INPUTS: u32 = 6;
/// `bb write_vk -t evm` key of zk/anon_claim. Compiled in, so the Wasm hash pins the circuit.
pub const VK: &[u8] = include_bytes!("../fixtures/vk");

const DAY_LEDGERS: u32 = 17_280;
// Matches the tripwire's COMMIT_TTL: its commit, our root records and the
// announcement all live for a day.
const ROOT_TTL: u32 = DAY_LEDGERS;
const PERSIST_TTL: u32 = 7 * DAY_LEDGERS;

/// Codes start at 300 so they never collide with tripwire (1 to 19, 2200s), pool,
/// SAC or verifier (9101 to 9211) codes, which can surface through `claim_anon`.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AnonError {
    InvalidPublicInputs = 300,
    NonCanonical = 301,
    UnknownRoot = 302,
    NotAnnounced = 303,
    RootTooNew = 304,
    RecipientMismatch = 305,
    ScopeMismatch = 306,
    ExploitMismatch = 307,
    NullifierUsed = 308,
    ProofRejected = 309,
    TreeFull = 310,
    InvalidLeaf = 311,
    InvalidVk = 312,
    NoUsableRoot = 313,
}

#[contracttype]
enum Key {
    Tripwire,
    Zeros,
    Frontier,
    Next,
    Latest,
    LatestAt,
    // Newest root recorded before LatestAt: the one an announcement in LatestAt can use.
    Prev,
    Root(BytesN<32>),
    Seen(BytesN<32>),
    Spent(BytesN<32>),
}

#[contractevent]
pub struct Committed {
    pub leaf: BytesN<32>,
    pub index: u32,
    pub root: BytesN<32>,
}

#[contractevent]
pub struct Announced {
    pub wasm_hash: BytesN<32>,
    pub exploit: Address,
    pub ledger: u32,
}

#[contractevent]
pub struct AnonClaimed {
    pub nullifier_hash: BytesN<32>,
    pub recipient: Address,
    pub wasm_hash: BytesN<32>,
}

fn to_u256(env: &Env, b: &BytesN<32>) -> U256 {
    U256::from_be_bytes(env, &Bytes::from(b.clone()))
}

fn from_u256(env: &Env, u: &U256) -> BytesN<32> {
    let mut out = [0u8; 32];
    u.to_be_bytes().copy_into_slice(&mut out);
    BytesN::from_array(env, &out)
}

/// True when `b` is a BN254 scalar below the modulus. The host would silently
/// reduce larger values, so they are refused instead.
pub fn is_canonical(env: &Env, b: &BytesN<32>) -> bool {
    to_u256(env, b) < <Bn254Fr as PoseidonField>::modulus(env)
}

/// Poseidon2 over BN254, t=4, matching Noir's `Poseidon2::hash(inputs, inputs.len())`.
pub fn poseidon2(
    env: &Env,
    sponge: &mut Poseidon2Sponge<4, Bn254Fr>,
    xs: &[&BytesN<32>],
) -> BytesN<32> {
    let mut v = Vec::new(env);
    for x in xs {
        v.push_back(to_u256(env, x));
    }
    from_u256(env, &sponge.compute_hash(&v))
}

/// Circuit encoding of an address: sha256 of its ScVal XDR with the top byte
/// cleared, so it fits in 248 bits and is always canonical.
pub fn address_field(env: &Env, a: &Address) -> BytesN<32> {
    let mut h = env.crypto().sha256(&a.clone().to_xdr(env)).to_array();
    h[0] = 0;
    BytesN::from_array(env, &h)
}

/// A 32-byte Wasm hash split into two 128-bit limbs (high, low), each a field element.
pub fn wasm_limbs(env: &Env, h: &BytesN<32>) -> (BytesN<32>, BytesN<32>) {
    let a = h.to_array();
    let mut hi = [0u8; 32];
    let mut lo = [0u8; 32];
    hi[16..].copy_from_slice(&a[..16]);
    lo[16..].copy_from_slice(&a[16..]);
    (BytesN::from_array(env, &hi), BytesN::from_array(env, &lo))
}

/// zero[0] = 0, zero[i+1] = H(zero[i], zero[i]); the empty subtree at each level.
pub fn zeros(env: &Env) -> Vec<BytesN<32>> {
    let mut sponge = Poseidon2Sponge::<4, Bn254Fr>::new(env);
    let mut out = Vec::new(env);
    let mut cur = BytesN::from_array(env, &[0u8; 32]);
    for _ in 0..DEPTH {
        out.push_back(cur.clone());
        cur = poseidon2(env, &mut sponge, &[&cur, &cur]);
    }
    out
}

fn input(env: &Env, pi: &Bytes, i: u32) -> BytesN<32> {
    let mut out = [0u8; 32];
    pi.slice(i * 32..(i + 1) * 32).copy_into_slice(&mut out);
    BytesN::from_array(env, &out)
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(DAY_LEDGERS, PERSIST_TTL);
}

fn tripwire(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&Key::Tripwire)
        .expect("set in constructor")
}

/// The exploit instance for `wasm_hash`: deployed by this contract with the hash as
/// salt, so its address is fixed before the Wasm is uploaded. The same hash is the
/// salt of the tripwire commitment.
fn exploit_address(env: &Env, wasm_hash: &BytesN<32>) -> Address {
    env.deployer()
        .with_current_contract(wasm_hash.clone())
        .deployed_address()
}

#[contract]
pub struct AnonClaim;

#[contractimpl]
impl AnonClaim {
    /// `tripwire` is fixed for life; the key is `VK`, never a deploy argument.
    pub fn __constructor(env: Env, tripwire: Address) -> Result<(), AnonError> {
        UltraHonkVerifier::new(&env, Flavour::Zk, &Bytes::from_slice(&env, VK))
            .map_err(|_| AnonError::InvalidVk)?;
        let i = env.storage().instance();
        let z = zeros(&env);
        i.set(&Key::Tripwire, &tripwire);
        i.set(&Key::Frontier, &z);
        i.set(&Key::Zeros, &z);
        i.set(&Key::Next, &0u32);
        extend_instance(&env);
        Ok(())
    }

    /// Appends `leaf = Poseidon2(nullifier, secret, wasm_hi, wasm_lo)` and records the
    /// new root with the current ledger. No auth: the leaf says nothing about its owner,
    /// though the transaction source account is still public.
    pub fn commit(env: Env, leaf: BytesN<32>) -> Result<u32, AnonError> {
        if !is_canonical(&env, &leaf) {
            return Err(AnonError::InvalidLeaf);
        }
        let i = env.storage().instance();
        let index: u32 = i.get(&Key::Next).unwrap_or(0);
        if index >= 1 << DEPTH {
            return Err(AnonError::TreeFull);
        }
        let now = env.ledger().sequence();
        if i.get::<_, u32>(&Key::LatestAt).is_some_and(|at| at < now) {
            let latest: BytesN<32> = i.get(&Key::Latest).expect("set with LatestAt");
            i.set(&Key::Prev, &latest);
        }
        let zeros: Vec<BytesN<32>> = i.get(&Key::Zeros).expect("set in constructor");
        let mut frontier: Vec<BytesN<32>> = i.get(&Key::Frontier).expect("set in constructor");
        let mut sponge = Poseidon2Sponge::<4, Bn254Fr>::new(&env);
        let mut cur = leaf.clone();
        for level in 0..DEPTH {
            if (index >> level) & 1 == 0 {
                frontier.set(level, cur.clone());
                let z = zeros.get(level).expect("DEPTH zeros");
                cur = poseidon2(&env, &mut sponge, &[&cur, &z]);
            } else {
                let left = frontier.get(level).expect("DEPTH nodes");
                cur = poseidon2(&env, &mut sponge, &[&left, &cur]);
            }
        }
        i.set(&Key::Frontier, &frontier);
        i.set(&Key::Next, &(index + 1));
        i.set(&Key::Latest, &cur);
        i.set(&Key::LatestAt, &now);
        let t = env.storage().temporary();
        let rk = Key::Root(cur.clone());
        if !t.has(&rk) {
            t.set(&rk, &now);
            t.extend_ttl(&rk, ROOT_TTL, ROOT_TTL);
        }
        extend_instance(&env);
        Committed {
            leaf,
            index,
            root: cur,
        }
        .publish(&env);
        Ok(index)
    }

    /// Records the first ledger `wasm_hash` became public here and commits to the
    /// tripwire as the hunter, which makes this contract `FirstFor(wasm_hash)`. Anyone
    /// may call it, ideally a relayer, after the note's commit and before the Wasm is
    /// uploaded. Only roots recorded strictly before this ledger can claim with it, so
    /// the newest such root is kept alive as long as the announcement.
    pub fn announce(env: Env, wasm_hash: BytesN<32>) -> Result<Address, AnonError> {
        let exploit = exploit_address(&env, &wasm_hash);
        let t = env.storage().temporary();
        let k = Key::Seen(wasm_hash.clone());
        if t.has(&k) {
            return Ok(exploit);
        }
        let ledger = env.ledger().sequence();
        let i = env.storage().instance();
        let usable: Option<BytesN<32>> = match i.get::<_, u32>(&Key::LatestAt) {
            Some(at) if at < ledger => i.get(&Key::Latest),
            _ => i.get(&Key::Prev),
        };
        // Refuse rather than reveal the hash with nothing left to prove against.
        let rk = Key::Root(usable.ok_or(AnonError::NoUsableRoot)?);
        if !t.has(&rk) {
            return Err(AnonError::NoUsableRoot);
        }
        t.extend_ttl(&rk, ROOT_TTL, ROOT_TTL);
        t.set(&k, &ledger);
        t.extend_ttl(&k, ROOT_TTL, ROOT_TTL);

        let me = env.current_contract_address();
        let tw = tripwire(&env);
        let c: BytesN<32> = env.invoke_contract(
            &tw,
            &Symbol::new(&env, "commitment_of"),
            vec![
                &env,
                me.into_val(&env),
                exploit.into_val(&env),
                wasm_hash.into_val(&env),
            ],
        );
        // The tripwire's `hunter.require_auth()` passes: we are its direct caller.
        // If another hunter committed to this hash first, the tripwire keeps them as
        // FirstFor and our claim will fail with its #18.
        env.invoke_contract::<()>(
            &tw,
            &Symbol::new(&env, "commit"),
            vec![
                &env,
                me.into_val(&env),
                c.into_val(&env),
                wasm_hash.into_val(&env),
            ],
        );
        extend_instance(&env);
        Announced {
            wasm_hash,
            exploit: exploit.clone(),
            ledger,
        }
        .publish(&env);
        Ok(exploit)
    }

    /// Deploys the exploit for an announced hash at its fixed address, once its Wasm is
    /// uploaded. Permissionless, so no hunter account appears as the deployer. The
    /// exploit takes no constructor arguments.
    pub fn deploy_exploit(env: Env, wasm_hash: BytesN<32>) -> Result<Address, AnonError> {
        if !env.storage().temporary().has(&Key::Seen(wasm_hash.clone())) {
            return Err(AnonError::NotAnnounced);
        }
        let exploit = exploit_address(&env, &wasm_hash);
        if exploit.executable().is_some() {
            return Ok(exploit);
        }
        Ok(env
            .deployer()
            .with_current_contract(wasm_hash.clone())
            .deploy_contract(ContractExecutable::Wasm(wasm_hash), ()))
    }

    /// Verifies a ZK UltraHonk proof for the six public inputs, then has the tripwire
    /// run the exploit, freeze the fleet and pay `recipient`. No auth: the proof
    /// authorizes, and every public input except the root and nullifier hash is
    /// recomputed here, so a copied proof can only pay the recipient it was made for.
    pub fn claim_anon(
        env: Env,
        proof: Bytes,
        public_inputs: Bytes,
        recipient: Address,
        wasm_hash: BytesN<32>,
    ) -> Result<(), AnonError> {
        if public_inputs.len() != PUBLIC_INPUTS * 32 {
            return Err(AnonError::InvalidPublicInputs);
        }
        let root = input(&env, &public_inputs, 0);
        let nullifier_hash = input(&env, &public_inputs, 1);
        // A non-canonical nullifier hash would be a second storage key for the same note.
        if !is_canonical(&env, &root) || !is_canonical(&env, &nullifier_hash) {
            return Err(AnonError::NonCanonical);
        }
        let t = env.storage().temporary();
        let root_at: u32 = t.get(&Key::Root(root)).ok_or(AnonError::UnknownRoot)?;
        let seen_at: u32 = t
            .get(&Key::Seen(wasm_hash.clone()))
            .ok_or(AnonError::NotAnnounced)?;
        if root_at >= seen_at {
            return Err(AnonError::RootTooNew);
        }
        if input(&env, &public_inputs, 2) != address_field(&env, &recipient) {
            return Err(AnonError::RecipientMismatch);
        }
        let tw = tripwire(&env);
        if input(&env, &public_inputs, 3) != address_field(&env, &tw) {
            return Err(AnonError::ScopeMismatch);
        }
        let (hi, lo) = wasm_limbs(&env, &wasm_hash);
        if input(&env, &public_inputs, 4) != hi || input(&env, &public_inputs, 5) != lo {
            return Err(AnonError::ExploitMismatch);
        }
        let p = env.storage().persistent();
        let spent = Key::Spent(nullifier_hash.clone());
        if p.has(&spent) {
            return Err(AnonError::NullifierUsed);
        }
        let verifier = UltraHonkVerifier::new(&env, Flavour::Zk, &Bytes::from_slice(&env, VK))
            .map_err(|_| AnonError::InvalidVk)?;
        verifier
            .verify(&proof, &public_inputs)
            .map_err(|_| AnonError::ProofRejected)?;

        p.set(&spent, &true);
        p.extend_ttl(&spent, PERSIST_TTL, PERSIST_TTL);
        extend_instance(&env);

        // Any tripwire refusal (#1 not armed, #14 too fresh, #18 not first, ...) reverts
        // the whole call, nullifier included. The exploit cannot re-enter us or the
        // tripwire: the host forbids re-entry.
        let me = env.current_contract_address();
        let to = MuxedAddress::from(recipient.clone());
        env.invoke_contract::<()>(
            &tw,
            &Symbol::new(&env, "claim_to"),
            vec![
                &env,
                me.into_val(&env),
                exploit_address(&env, &wasm_hash).into_val(&env),
                wasm_hash.into_val(&env),
                to.to_val(),
            ],
        );
        AnonClaimed {
            nullifier_hash,
            recipient,
            wasm_hash,
        }
        .publish(&env);
        Ok(())
    }

    pub fn tripwire(env: Env) -> Address {
        tripwire(&env)
    }

    pub fn exploit_of(env: Env, wasm_hash: BytesN<32>) -> Address {
        exploit_address(&env, &wasm_hash)
    }

    pub fn latest_root(env: Env) -> Option<BytesN<32>> {
        env.storage().instance().get(&Key::Latest)
    }

    pub fn root_ledger(env: Env, root: BytesN<32>) -> Option<u32> {
        env.storage().temporary().get(&Key::Root(root))
    }

    pub fn announced_at(env: Env, wasm_hash: BytesN<32>) -> Option<u32> {
        env.storage().temporary().get(&Key::Seen(wasm_hash))
    }

    pub fn is_spent(env: Env, nullifier_hash: BytesN<32>) -> bool {
        env.storage().persistent().has(&Key::Spent(nullifier_hash))
    }

    pub fn next_index(env: Env) -> u32 {
        env.storage().instance().get(&Key::Next).unwrap_or(0)
    }
}
