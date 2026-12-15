//! Property tests for the growth-per-share invariant the bounty is paid on.
//! Approach from the official guide: developers.stellar.org/docs/build/guides/testing/fuzzing

use crate::*;
use arbitrary::Arbitrary;
use proptest::prelude::*;
use proptest_arbitrary_interop::arb;
use soroban_sdk::{testutils::EnvTestConfig, ContractExecutable};

#[derive(Arbitrary, Debug, Clone)]
enum Op {
    Deposit { a: u32, b: u32 },
    Swap { a_for_b: bool, amt: u32 },
    Withdraw { pct: u8 },
    Trader { a_for_b: bool, amt: u32 },
}

struct Pool {
    env: Env,
    id: Address,
    lp: Address,
    trader: Address,
}

impl Pool {
    fn new(wasm: &[u8]) -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        let issuer = Address::generate(&env);
        let ta = env
            .register_stellar_asset_contract_v2(issuer.clone())
            .address();
        let tb = env.register_stellar_asset_contract_v2(issuer).address();
        let id = env.register(wasm, (ta.clone(), tb.clone()));
        let lp = Address::generate(&env);
        let trader = Address::generate(&env);
        for who in [&lp, &trader] {
            StellarAssetClient::new(&env, &ta).mint(who, &(1i128 << 60));
            StellarAssetClient::new(&env, &tb).mint(who, &(1i128 << 60));
        }
        pool::Client::new(&env, &id).deposit(&lp, &DECOY_A, &DECOY_B, &0);
        Pool {
            env,
            id,
            lp,
            trader,
        }
    }
    /// A funded pool switched to the frozen build, as a fleet freeze leaves it.
    fn frozen() -> Self {
        let p = Pool::new(POOL_V2);
        let h = p.env.deployer().upload_contract_wasm(POOL_FROZEN);
        p.env.as_contract(&p.id, || {
            p.env
                .deployer()
                .update_current_contract(ContractExecutable::Wasm(h))
        });
        p
    }
    fn c(&self) -> pool::Client<'_> {
        pool::Client::new(&self.env, &self.id)
    }
    fn apply(&self, op: &Op) {
        let c = self.c();
        let _ = match *op {
            Op::Deposit { a, b } => c
                .try_deposit(&self.lp, &(a as i128 + 1), &(b as i128 + 1), &0)
                .map(|_| ()),
            Op::Swap { a_for_b, amt } => c
                .try_swap(&self.lp, &a_for_b, &(amt as i128 + 1), &0)
                .map(|_| ()),
            Op::Trader { a_for_b, amt } => c
                .try_swap(&self.trader, &a_for_b, &(amt as i128 * 1_000 + 1), &0)
                .map(|_| ()),
            Op::Withdraw { pct } => {
                let s = c.shares(&self.lp) * (pct as i128 % 100) / 100;
                c.try_withdraw(&self.lp, &s).map(|_| ())
            }
        };
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(96))]

    /// The patched build never breaches, whatever honest users do. So the bounty
    /// cannot be paid for anything but a real bug.
    #[test]
    fn patched_v2_never_breaches_under_any_op_sequence(ops in arb::<std::vec::Vec<Op>>()) {
        let p = Pool::new(POOL_V2);
        for op in ops.iter().take(24) {
            let before = p.c().state();
            p.apply(op);
            prop_assert!(!pool_core::breached(&p.env, p.c().state(), before), "op {:?}", op);
        }
    }

    /// The live build breaches on any partial withdrawal: the planted bug is real.
    #[test]
    fn live_v1_breaches_on_every_partial_withdrawal(pct in 1u8..99) {
        let p = Pool::new(POOL_V1);
        let before = p.c().state();
        p.c().withdraw(&p.lp, &(p.c().shares(&p.lp) * pct as i128 / 100));
        prop_assert!(pool_core::breached(&p.env, p.c().state(), before));
    }

    /// The frozen build never breaches either: LPs exiting a frozen fleet are safe.
    #[test]
    fn frozen_build_never_breaches(ops in arb::<std::vec::Vec<Op>>()) {
        let p = Pool::frozen();
        prop_assert_eq!(p.c().version(), 99);
        for op in ops.iter().take(24) {
            let before = p.c().state();
            p.apply(op);
            prop_assert!(!pool_core::breached(&p.env, p.c().state(), before), "op {:?}", op);
        }
    }
}
