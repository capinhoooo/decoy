//! Fleet deploy, the shared tag, the frozen build, checkpoints and trip_breach.

use crate::*;
use soroban_sdk::{ContractExecutable, ContractExecutableRef, Executable};

#[test]
fn fleet_shares_one_tag_and_every_member_resolves_to_it() {
    let fx = setup(4, Live::V1);
    assert_eq!(fx.twc().tag_hash(), Some(fx.h.v1.clone()));
    assert!(fx.twc().identical());
    for p in &fx.fleet {
        assert_eq!(p.executable(), Some(Executable::Wasm(fx.h.v1.clone())));
    }
    assert_eq!(fx.versions(), std::vec![1, 1, 1, 1]);
}

#[test]
fn pools_expose_openzeppelin_paused_and_generic_health() {
    let fx = setup(2, Live::V1);
    assert!(!fx.pool(1).paused());
    let (ra, rb, s) = fx.pool(1).state();
    let (num, den) = fx.pool(1).decoy_health();
    let u = |x: i128| soroban_sdk::U256::from_u128(&fx.env, x as u128);
    assert_eq!((num, den), (u(ra).mul(&u(rb)), u(s).mul(&u(s))));
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(fx.try_commit_and_claim(&hunter, &ex), Ok(Ok(())));
    assert!(fx.pool(1).paused(), "one tag write pauses every pool");
}

#[test]
fn frozen_build_keeps_lp_exit_open_and_refuses_swaps_and_deposits() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(fx.try_commit_and_claim(&hunter, &ex), Ok(Ok(())));
    fx.env.mock_all_auths();

    let trader = Address::generate(&fx.env);
    fx.mint(&fx.ta, &trader, 1_0000000);
    assert_eq!(
        fx.pool(1).try_swap(&trader, &true, &1_0000000, &0),
        Err(Ok(pool::PoolError::EnforcedPause))
    );
    assert_eq!(
        fx.pool(1).try_deposit(&trader, &1, &1, &0),
        Err(Ok(pool::PoolError::EnforcedPause))
    );

    let before = fx.pool(2).state();
    let shares = fx.pool(2).shares(&fx.lp);
    let a0 = fx.bal(&fx.ta, &fx.lp);
    let (oa, ob) = fx.pool(2).withdraw(&fx.lp, &shares);
    // The LP owns every share except the 1,000 locked forever by the first deposit.
    assert_eq!(
        (oa, ob),
        (shares * before.0 / before.2, shares * before.1 / before.2),
        "LP exits at floor value"
    );
    assert_eq!(fx.bal(&fx.ta, &fx.lp) - a0, oa);
    assert_eq!(fx.pool(2).state().2, 1_000, "only the locked shares remain");
}

