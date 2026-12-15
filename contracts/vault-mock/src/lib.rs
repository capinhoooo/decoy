#![no_std]
//! Test fixture: a single-asset share vault (ERC-4626 style, like a DeFindex vault),
//! to show tripwire is not tied to the AMM. Health is `(total_assets, total_shares)`.
//! `buggy = true` carries the same burn-before-divide bug as pool-v1. Never deployed.

use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env, U256};

#[contracttype]
#[derive(Clone)]
enum K {
    Asset,
    Buggy,
    Assets,
    Shares,
    Of(Address),
}

#[contract]
pub struct Vault;

fn get(env: &Env, k: &K) -> i128 {
    env.storage().instance().get(k).unwrap_or(0)
}

#[contractimpl]
impl Vault {
    pub fn __constructor(env: Env, asset: Address, buggy: bool) {
        env.storage().instance().set(&K::Asset, &asset);
        env.storage().instance().set(&K::Buggy, &buggy);
    }

    pub fn deposit(env: Env, to: Address, amount: i128) -> i128 {
        to.require_auth();
        let (a, s) = (get(&env, &K::Assets), get(&env, &K::Shares));
        let minted = if s == 0 { amount } else { amount * s / a };
        let asset: Address = env.storage().instance().get(&K::Asset).expect("asset");
        token::Client::new(&env, &asset).transfer(&to, env.current_contract_address(), &amount);
        env.storage().instance().set(&K::Assets, &(a + amount));
        env.storage().instance().set(&K::Shares, &(s + minted));
        let held = env
            .storage()
            .instance()
            .get(&K::Of(to.clone()))
            .unwrap_or(0i128);
        env.storage().instance().set(&K::Of(to), &(held + minted));
        minted
    }

    pub fn withdraw(env: Env, to: Address, shares: i128) -> i128 {
        to.require_auth();
        let (a, s) = (get(&env, &K::Assets), get(&env, &K::Shares));
        let buggy: bool = env.storage().instance().get(&K::Buggy).expect("buggy");
        let out = if buggy && s > shares {
            shares * a / (s - shares)
        } else {
            shares * a / s
        };
        let out = out.min(a);
        let held: i128 = env
            .storage()
            .instance()
            .get(&K::Of(to.clone()))
            .unwrap_or(0);
        assert!(held >= shares, "insufficient");
        let asset: Address = env.storage().instance().get(&K::Asset).expect("asset");
        token::Client::new(&env, &asset).transfer(&env.current_contract_address(), &to, &out);
        env.storage().instance().set(&K::Assets, &(a - out));
        env.storage().instance().set(&K::Shares, &(s - shares));
        env.storage().instance().set(&K::Of(to), &(held - shares));
        out
    }

    pub fn asset(env: Env) -> Address {
        env.storage().instance().get(&K::Asset).expect("asset")
    }

    pub fn total_assets(env: Env) -> i128 {
        get(&env, &K::Assets)
    }

    /// The whole adapter: value per share is assets over shares.
    pub fn decoy_health(env: Env) -> (U256, U256) {
        let u = |x: i128| U256::from_u128(&env, x as u128);
        (u(get(&env, &K::Assets)), u(get(&env, &K::Shares)))
    }

    pub fn version(_env: Env) -> u32 {
        7
    }
}
