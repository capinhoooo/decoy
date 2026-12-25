//! Integration tests against the real wasm built by `stellar contract build`.
//! Run `bun run test:contracts` (or build first, then `cargo test`).
#![cfg(test)]
#![allow(clippy::inconsistent_digit_grouping)]
extern crate std;

mod admin;
mod claim;
mod fleet;
mod fleet_props;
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

impl Fx {
    pub fn twc(&self) -> tripwire::Client<'_> {
        tripwire::Client::new(&self.env, &self.tw)
    }
    pub fn pool(&self, i: usize) -> pool::Client<'_> {
        pool::Client::new(&self.env, &self.fleet[i])
    }
    pub fn regc(&self) -> registry::Client<'_> {
        registry::Client::new(&self.env, &self.reg)
    }
    pub fn bal(&self, token: &Address, who: &Address) -> i128 {
        TokenClient::new(&self.env, token).balance(who)
    }
    /// Restores blanket auth mocking first: claim helpers narrow it to the hunter.
    pub fn mint(&self, token: &Address, to: &Address, amt: i128) {
        self.env.mock_all_auths();
        StellarAssetClient::new(&self.env, token).mint(to, &amt);
    }
    pub fn states(&self) -> std::vec::Vec<(i128, i128, i128)> {
        (0..self.fleet.len())
            .map(|i| self.pool(i).state())
            .collect()
    }
    /// Constructor args of the reference AMM pool: `(token_a, token_b)`.
    pub fn amm_args(&self) -> soroban_sdk::Vec<soroban_sdk::Val> {
        soroban_sdk::vec![
            &self.env,
            self.ta.into_val(&self.env),
            self.tb.into_val(&self.env)
        ]
    }
    pub fn versions(&self) -> std::vec::Vec<u32> {
        self.twc().versions().iter().collect()
    }
    pub fn advance(&self, ledgers: u32, secs: u64) {
        self.env.ledger().with_mut(|l| {
            l.sequence_number += ledgers;
            l.timestamp += secs;
        });
    }

    /// Reference exploit, funded with the decoy's reserves so its deposit succeeds.
    pub fn funded_exploit(&self) -> Address {
        let ex = self.env.register(exploit::WASM, ());
        self.mint(&self.ta, &ex, DECOY_A);
        self.mint(&self.tb, &ex, DECOY_B);
        ex
    }

    /// Test fixture exploit. Modes: 0 drain, 2 re-enter `aux`, 3 no-op, 4 swap, 5 no nested auth.
    pub fn fixture(&self, mode: u32, amt_a: i128, amt_b: i128, aux: Option<Address>) -> Address {
        let cfg = fixtures::Cfg {
            mode,
            iters: 0,
            amt_a,
            amt_b,
            aux,
        };
        self.env.register(fixtures::WASM, (cfg,))
    }

    /// Commits for `hunter`, waits out the reveal delay, then mocks only the
    /// hunter's root auth for `claim` (no blanket auth mocking).
    pub fn commit_for(&self, hunter: &Address, exploit: &Address, salt: &BytesN<32>) {
        let c = self.twc().commitment_of(hunter, exploit, salt);
        self.twc().commit(hunter, &c, &wasm_of(exploit));
    }

    pub fn auth_claim(&self, hunter: &Address, exploit: &Address, salt: &BytesN<32>) {
        self.env.set_auths(&[]);
        self.env.mock_auths(&[MockAuth {
            address: hunter,
            invoke: &MockAuthInvoke {
                contract: &self.tw,
                fn_name: "claim",
                args: (hunter, exploit, salt).into_val(&self.env),
                sub_invokes: &[],
            },
        }]);
    }

    /// Full honest path: commit, one ledger later, claim with real auth.
    pub fn try_commit_and_claim(&self, hunter: &Address, exploit: &Address) -> TryRes<()> {
        let salt = BytesN::from_array(&self.env, &[42u8; 32]);
        self.commit_for(hunter, exploit, &salt);
        self.advance(1, 5);
        self.auth_claim(hunter, exploit, &salt);
        self.twc().try_claim(hunter, exploit, &salt)
    }

    /// Patch through the timelock and the registry gate.
    pub fn patch_to(&self, hash: &BytesN<32>, version: &str) {
        self.env.mock_all_auths();
        let v = String::from_str(&self.env, version);
        self.regc()
            .publish(&String::from_str(&self.env, REG_NAME), &v, hash);
        self.twc().propose_patch(hash, &v);
        self.advance(1, DELAY);
        self.twc().apply_patch();
    }
}

pub fn setup(n: u32, live: Live) -> Fx {
    let env = Env::default();
    // Network TTL settings as on testnet and mainnet today.
    env.ledger().set_min_persistent_entry_ttl(120_960);
    env.ledger().set_min_temp_entry_ttl(720);
    env.ledger().set_max_entry_ttl(3_110_400);
    env.mock_all_auths();
    let h = Hashes {
        v1: env.deployer().upload_contract_wasm(POOL_V1),
        v2: env.deployer().upload_contract_wasm(POOL_V2),
        frozen: env.deployer().upload_contract_wasm(POOL_FROZEN),
    };
    let live_hash = match live {
        Live::V1 => h.v1.clone(),
        Live::V2 => h.v2.clone(),
    };
    let issuer = Address::generate(&env);
    let ta = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let tb = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let bt = env.register_stellar_asset_contract_v2(issuer).address();
    let admin = Address::generate(&env);
    let reg = env.register(registry::WASM, ());
    let tw = env.register(
        tripwire::WASM,
        (
            admin.clone(),
            String::from_str(&env, "decoy-pool"),
            live_hash,
            h.frozen.clone(),
            bt.clone(),
            BOUNTY,
            DELAY,
            reg.clone(),
            String::from_str(&env, REG_NAME),
        ),
    );
    let twc = tripwire::Client::new(&env, &tw);
    let fleet: std::vec::Vec<Address> = twc
        .deploy_fleet(
            &n,
            &soroban_sdk::vec![&env, ta.into_val(&env), tb.into_val(&env)],
            &BytesN::from_array(&env, &[7u8; 32]),
        )
        .iter()
        .collect();
    let lp = Address::generate(&env);
    let fx = Fx {
        env,
        admin,
        tw,
        reg,
        ta,
        tb,
        bt,
        h,
        fleet,
        lp,
    };
    fx.mint(&fx.bt, &fx.tw, BOUNTY);
    for i in 0..fx.fleet.len() {
        let m = if i == 0 { 1 } else { PROD_MULT };
        fx.mint(&fx.ta, &fx.lp, DECOY_A * m);
        fx.mint(&fx.tb, &fx.lp, DECOY_B * m);
        fx.pool(i)
            .deposit(&fx.lp, &(DECOY_A * m), &(DECOY_B * m), &0);
        fx.twc().poke(&fx.fleet[i]);
    }
    fx
}
