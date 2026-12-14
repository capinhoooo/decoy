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

pub fn init(env: &Env, token_a: Address, token_b: Address) {
    let s = env.storage().instance();
    s.set(&DataKey::TokenA, &token_a);
    s.set(&DataKey::TokenB, &token_b);
    put_state(env, (0, 0, 0));
}

pub fn state(env: &Env) -> Snap {
    let s = env.storage().instance();
    (
        s.get(&DataKey::ReserveA).unwrap_or(0),
        s.get(&DataKey::ReserveB).unwrap_or(0),
        s.get(&DataKey::TotalShares).unwrap_or(0),
    )
}

pub fn tokens(env: &Env) -> (Address, Address) {
    let s = env.storage().instance();
    (
        s.get(&DataKey::TokenA).expect("init"),
        s.get(&DataKey::TokenB).expect("init"),
    )
}

fn put_state(env: &Env, st: Snap) {
    let s = env.storage().instance();
    s.set(&DataKey::ReserveA, &st.0);
    s.set(&DataKey::ReserveB, &st.1);
    s.set(&DataKey::TotalShares, &st.2);
}

pub fn shares_of(env: &Env, who: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::Shares(who.clone()))
        .unwrap_or(0)
}

fn set_shares(env: &Env, who: &Address, v: i128) {
    let key = DataKey::Shares(who.clone());
    let p = env.storage().persistent();
    if v == 0 {
        p.remove(&key);
    } else {
        p.set(&key, &v);
        p.extend_ttl(&key, SHARES_TTL_THRESHOLD, SHARES_TTL_EXTEND);
    }
}

fn within_cap(st: Snap) -> Result<Snap, PoolError> {
    if st.0 >= MAX_AMOUNT || st.1 >= MAX_AMOUNT || st.2 >= MAX_AMOUNT {
        return Err(PoolError::TooLarge);
    }
    Ok(st)
}

fn isqrt(n: i128) -> i128 {
    if n < 2 {
        return n;
    }
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    x
}

/// Mints shares for `a` and `b`; refuses if fewer than `min_shares` would be minted.
pub fn deposit(
    env: &Env,
    to: Address,
    a: i128,
    b: i128,
    min_shares: i128,
) -> Result<i128, PoolError> {
    to.require_auth();
    if a <= 0 || b <= 0 {
        return Err(PoolError::ZeroAmount);
    }
    if a >= MAX_AMOUNT || b >= MAX_AMOUNT {
        return Err(PoolError::TooLarge);
    }
    let (ra, rb, s) = state(env);
    // Shares backed by nothing: minting here would gift the deposit to old holders.
    if s > 0 && (ra == 0 || rb == 0) {
        return Err(PoolError::Insufficient);
    }
    // Rounds down, so growth per share never falls on deposit.
    let (supply, minted) = if s == 0 {
        let root = isqrt(a * b);
        if root <= MIN_LIQUIDITY {
            return Err(PoolError::ZeroAmount);
        }
        (root, root - MIN_LIQUIDITY)
    } else {
        let m = core::cmp::min(a * s / ra, b * s / rb);
        (m, m)
    };
    if minted <= 0 {
        return Err(PoolError::ZeroAmount);
    }
    if minted < min_shares {
        return Err(PoolError::Slippage);
    }
    let next = within_cap((ra + a, rb + b, s + supply))?;
    let (ta, tb) = tokens(env);
    let me = env.current_contract_address();
    token::Client::new(env, &ta).transfer(&to, &me, &a);
    token::Client::new(env, &tb).transfer(&to, &me, &b);
    put_state(env, next);
    set_shares(env, &to, shares_of(env, &to) + minted);
    Ok(minted)
}

pub fn swap(
    env: &Env,
    trader: Address,
    a_for_b: bool,
    amount_in: i128,
    min_out: i128,
) -> Result<i128, PoolError> {
    trader.require_auth();
    if amount_in <= 0 {
        return Err(PoolError::ZeroAmount);
    }
    if amount_in >= MAX_AMOUNT {
        return Err(PoolError::TooLarge);
    }
    let (ra, rb, s) = state(env);
    let (r_in, r_out) = if a_for_b { (ra, rb) } else { (rb, ra) };
    // 0.3% fee, constant product, rounds down in the pool's favour.
    let in_fee = amount_in * 997;
    let num = in_fee.checked_mul(r_out).ok_or(PoolError::TooLarge)?;
    let den = r_in
        .checked_mul(1000)
        .and_then(|x| x.checked_add(in_fee))
        .ok_or(PoolError::TooLarge)?;
    let out = num / den;
    if out <= 0 || out < min_out {
        return Err(PoolError::Slippage);
    }
    let next = if a_for_b {
        (ra + amount_in, rb - out, s)
    } else {
        (ra - out, rb + amount_in, s)
    };
    let next = within_cap(next)?;
    let (ta, tb) = tokens(env);
    let (t_in, t_out) = if a_for_b { (ta, tb) } else { (tb, ta) };
    let me = env.current_contract_address();
    token::Client::new(env, &t_in).transfer(&trader, &me, &amount_in);
    token::Client::new(env, &t_out).transfer(&me, &trader, &out);
    put_state(env, next);
    Ok(out)
}

pub fn withdraw(
    env: &Env,
    to: Address,
    shares: i128,
    mode: WithdrawMode,
) -> Result<(i128, i128), PoolError> {
    to.require_auth();
    if shares <= 0 {
        return Err(PoolError::ZeroAmount);
    }
    let held = shares_of(env, &to);
    if held < shares {
        return Err(PoolError::Insufficient);
    }
    let (ra, rb, s) = state(env);
    let (oa, ob) = match mode {
        WithdrawMode::Floor => (shares * ra / s, shares * rb / s),
        WithdrawMode::BurnFirst => {
            let after = s - shares;
            if after == 0 {
                (ra, rb)
            } else {
                (shares * ra / after, shares * rb / after)
            }
        }
    };
    // Caps the planted bug at the pool's balance: it drains, it cannot mint.
    let (oa, ob) = (oa.min(ra), ob.min(rb));
    let (ta, tb) = tokens(env);
    let me = env.current_contract_address();
    if oa > 0 {
        token::Client::new(env, &ta).transfer(&me, &to, &oa);
    }
    if ob > 0 {
        token::Client::new(env, &tb).transfer(&me, &to, &ob);
    }
    put_state(env, (ra - oa, rb - ob, s - shares));
    set_shares(env, &to, held - shares);
    Ok((oa, ob))
}

fn u(env: &Env, x: i128) -> U256 {
    // Reserves and shares are never negative.
    U256::from_u128(env, x as u128)
}

/// Value per share as a fraction `num / den` that must never fall.
/// This is the generic interface tripwire reads (`decoy_health`). Any pool or
/// vault can implement it; both parts must stay below 2^128 so the cross
/// products in `fell` fit in 256 bits.
pub type Health = (U256, U256);

/// Constant product: `sqrt(ra*rb)/S`, squared to avoid the sqrt: `(ra*rb, S^2)`.
/// Caps keep each value below 2^63, so both parts stay below 2^126.
pub fn health(env: &Env, st: Snap) -> Health {
    (
        u(env, st.0).mul(&u(env, st.1)),
        u(env, st.2).mul(&u(env, st.2)),
    )
}

/// Strict check: `now` is below `ck`. An empty pool or empty checkpoint never breaches.
pub fn fell(now: &Health, ck: &Health) -> bool {
    let zero = U256::from_u32(now.1.env(), 0);
    if now.1 == zero || ck.1 == zero {
        return false;
    }
    now.0.mul(&ck.1) < ck.0.mul(&now.1)
}

/// `fell` on raw pool states.
pub fn breached(env: &Env, now: Snap, ck: Snap) -> bool {
    fell(&health(env, now), &health(env, ck))
}
