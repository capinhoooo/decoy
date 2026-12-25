//! claim: the hack is the off switch.

use crate::*;
use soroban_sdk::{
    testutils::{Events as _, MuxedAddress as _},
    Event, MuxedAddress,
};

#[test]
fn claim_pays_hunter_and_freezes_whole_fleet_in_one_call() {
    for n in [2u32, 3, 5] {
        let fx = setup(n, Live::V1);
        let hunter = Address::generate(&fx.env);
        let ex = fx.funded_exploit();
        let prod_before = fx.states()[1..].to_vec();

        assert_eq!(fx.try_commit_and_claim(&hunter, &ex), Ok(Ok(())));
        let ledger = fx.env.ledger().sequence();

        // Same invocation: exploit ran, bounty paid, every pool frozen.
        let events = fx.env.events().all();
        let frozen = tripwire::FleetFrozen {
            reason: tripwire::Reason::Claimed(hunter.clone()),
            frozen_hash: fx.h.frozen.clone(),
            ledger,
        };
        let claimed = tripwire::Claimed {
            hunter: hunter.clone(),
            exploit: ex.clone(),
            decoy: fx.fleet[0].clone(),
            bounty: BOUNTY,
            paid_to: hunter.clone(),
            paid_to_id: None,
        };
        assert!(events.events().contains(&frozen.to_xdr(&fx.env, &fx.tw)));
        assert!(events.events().contains(&claimed.to_xdr(&fx.env, &fx.tw)));

        let (ra, rb, _) = fx.pool(0).state();
        assert_eq!((ra, rb), (0, 0), "decoy reserves fully drained");
        assert_eq!(
            fx.bal(&fx.ta, &ex),
            2 * DECOY_A,
            "exploit keeps the decoy liquidity"
        );
        assert_eq!(fx.bal(&fx.bt, &hunter), BOUNTY);
        assert_eq!(fx.bal(&fx.bt, &fx.tw), 0);
        assert_eq!(
            fx.twc().status(),
            tripwire::Status::Frozen(tripwire::Reason::Claimed(hunter.clone()), ledger)
        );
        assert_eq!(fx.twc().tag_hash(), Some(fx.h.frozen.clone()));
        assert!(fx.versions().iter().all(|v| *v == 99));
        assert_eq!(
            fx.states()[1..].to_vec(),
            prod_before,
            "production untouched"
        );
    }
}

#[test]
fn rejects_claim_without_commit() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let salt = BytesN::from_array(&fx.env, &[1u8; 32]);
    fx.auth_claim(&hunter, &ex, &salt);
    assert_eq!(
        fx.twc().try_claim(&hunter, &ex, &salt),
        trip_err(tripwire::TripError::NoCommit)
    );
}

#[test]
fn rejects_claim_in_the_commit_ledger() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let salt = BytesN::from_array(&fx.env, &[1u8; 32]);
    fx.commit_for(&hunter, &ex, &salt);
    fx.auth_claim(&hunter, &ex, &salt);
    assert_eq!(
        fx.twc().try_claim(&hunter, &ex, &salt),
        trip_err(tripwire::TripError::CommitTooFresh)
    );
}

#[test]
fn rejects_front_runner_who_copies_a_deployed_exploit() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let thief = Address::generate(&fx.env);
    let salt = BytesN::from_array(&fx.env, &[9u8; 32]);
    // Hunter commits before the exploit is visible on-chain.
    let ex = fx.funded_exploit();
    fx.commit_for(&hunter, &ex, &salt);
    fx.advance(1, 5);

    // The thief sees the exploit and the revealed salt, but has no commit of its own.
    fx.auth_claim(&thief, &ex, &salt);
    assert_eq!(
        fx.twc().try_claim(&thief, &ex, &salt),
        trip_err(tripwire::TripError::NoCommit)
    );
    // Committing now is too late: the hunter can reveal in this very ledger.
    fx.env.mock_all_auths();
    fx.commit_for(&thief, &ex, &salt);
    fx.auth_claim(&thief, &ex, &salt);
    assert_eq!(
        fx.twc().try_claim(&thief, &ex, &salt),
        trip_err(tripwire::TripError::CommitTooFresh)
    );
    fx.auth_claim(&hunter, &ex, &salt);
    fx.twc().claim(&hunter, &ex, &salt);
    assert_eq!(fx.bal(&fx.bt, &hunter), BOUNTY);
    assert_eq!(fx.bal(&fx.bt, &thief), 0);
}

#[test]
fn rejects_recommit_that_would_reset_age() {
    let fx = setup(2, Live::V1);
    let c = BytesN::from_array(&fx.env, &[5u8; 32]);
    let h = BytesN::from_array(&fx.env, &[6u8; 32]);
    let who = Address::generate(&fx.env);
    fx.twc().commit(&who, &c, &h);
    let first = fx.twc().committed_at(&c);
    fx.advance(3, 15);
    fx.twc().commit(&who, &c, &h);
    assert_eq!(fx.twc().committed_at(&c), first);
}

#[test]
fn rejects_claim_without_hunter_signature() {
    let fx = setup(2, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let salt = BytesN::from_array(&fx.env, &[42u8; 32]);
    fx.commit_for(&hunter, &ex, &salt);
    fx.advance(1, 5);
    fx.env.set_auths(&[]);
    assert!(fx.twc().try_claim(&hunter, &ex, &salt).is_err());
    assert_eq!(fx.twc().status(), tripwire::Status::Armed);
}

#[test]
fn rejects_greedy_exploit_and_rolls_back_its_gains() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.env.register(greedy::WASM, (fx.fleet[1].clone(),));
    fx.mint(&fx.ta, &ex, DECOY_A * PROD_MULT);
    fx.mint(&fx.tb, &ex, DECOY_B * PROD_MULT);
    let before = fx.states();
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &ex),
        trip_err(tripwire::TripError::GreedyExploit)
    );
    assert_eq!(fx.states(), before, "both drains rolled back");
    assert_eq!(fx.bal(&fx.ta, &ex), DECOY_A * PROD_MULT);
    assert_eq!(fx.twc().status(), tripwire::Status::Armed);
}

#[test]
fn rejects_exploit_that_does_not_breach() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let noop = fx.fixture(3, 0, 0, None);
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &noop),
        trip_err(tripwire::TripError::NotBreached)
    );
    // An honest swap moves the price but grows value per share (fee): still no breach.
    let swapper = fx.fixture(4, 10_0000000, 0, None);
    fx.mint(&fx.ta, &swapper, 10_0000000);
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &swapper),
        trip_err(tripwire::TripError::NotBreached)
    );
}

#[test]
fn rejects_same_exploit_once_fleet_runs_patched_v2() {
    let fx = setup(3, Live::V2);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let before = fx.states();
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &ex),
        trip_err(tripwire::TripError::NotBreached)
    );
    assert_eq!(fx.states(), before);
    assert_eq!(
        fx.bal(&fx.ta, &ex),
        DECOY_A,
        "deposit returned, rolled back anyway"
    );
}

#[test]
fn rejects_exploit_that_reenters_tripwire() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.fixture(2, 0, 0, Some(fx.tw.clone()));
    assert!(fx.try_commit_and_claim(&hunter, &ex).is_err());
    assert_eq!(fx.twc().status(), tripwire::Status::Armed);
}

#[test]
fn rejects_exploit_missing_nested_invoker_auth() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.fixture(5, 1_0000000, 2_0000000, None);
    fx.mint(&fx.ta, &ex, 1_0000000);
    fx.mint(&fx.tb, &ex, 2_0000000);
    assert!(fx.try_commit_and_claim(&hunter, &ex).is_err());
    assert_eq!(fx.twc().status(), tripwire::Status::Armed);
}

#[test]
fn rejects_claim_when_production_already_breached_then_anyone_trips() {
    let fx = setup(3, Live::V1);
    // A thief drains production pool 1 directly, skipping the bounty.
    let thief = fx.funded_exploit();
    fx.mint(&fx.ta, &thief, DECOY_A * PROD_MULT);
    fx.mint(&fx.tb, &thief, DECOY_B * PROD_MULT);
    exploit::Client::new(&fx.env, &thief).run(&fx.fleet[1]);
    assert!(fx.twc().is_breached(&fx.fleet[1]));

    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &ex),
        trip_err(tripwire::TripError::ProductionAlreadyBreached)
    );

    // Permissionless: no auth mocked at all.
    fx.env.set_auths(&[]);
    fx.twc().trip_breach(&fx.fleet[1]);
    assert_eq!(
        fx.twc().status(),
        tripwire::Status::Frozen(
            tripwire::Reason::Breach(fx.fleet[1].clone()),
            fx.env.ledger().sequence()
        )
    );
    assert!(fx.versions().iter().all(|v| *v == 99));
}

#[test]
fn rejects_second_claim_after_freeze() {
    let fx = setup(2, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(fx.try_commit_and_claim(&hunter, &ex), Ok(Ok(())));
    let ex2 = fx.funded_exploit();
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &ex2),
        trip_err(tripwire::TripError::NotArmed)
    );
}

#[test]
fn rejects_claim_when_bounty_unfunded() {
    let fx = setup(2, Live::V1);
    let sink = Address::generate(&fx.env);
    TokenClient::new(&fx.env, &fx.bt).transfer(&fx.tw, &sink, &1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &ex),
        trip_err(tripwire::TripError::BountyUnfunded)
    );
}

#[test]
fn claim_fits_mainnet_limits_at_max_fleet() {
    let fx = setup(16, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let salt = BytesN::from_array(&fx.env, &[42u8; 32]);
    fx.commit_for(&hunter, &ex, &salt);
    fx.advance(1, 5);
    fx.auth_claim(&hunter, &ex, &salt);
    // Mainnet tx instruction limit. Memory is raised only for the test harness's
    // never-refunded diagnostic shadow budget (spike finding).
    fx.env
        .cost_estimate()
        .budget()
        .reset_limits(400_000_000, 400_000_000);
    fx.twc().claim(&hunter, &ex, &salt);
    let r = fx.env.cost_estimate().resources();
    std::println!(
        "claim n=16: insns={} mem={} write_entries={}",
        r.instructions,
        r.mem_bytes,
        r.write_entries
    );
    assert!(r.instructions < 400_000_000);
    assert!(r.mem_bytes < 41_943_040);
}

// Regressions from the independent audit (H-1, M-2).

#[test]
fn rejects_copier_reusing_the_hunters_deployed_exploit_in_the_same_ledger() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let copier = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let (s1, s2) = (
        BytesN::from_array(&fx.env, &[1u8; 32]),
        BytesN::from_array(&fx.env, &[2u8; 32]),
    );
    // Both commit in the same ledger; the hunter's commit for this wasm lands first.
    fx.commit_for(&hunter, &ex, &s1);
    fx.commit_for(&copier, &ex, &s2);
    fx.advance(1, 5);
    fx.auth_claim(&copier, &ex, &s2);
    assert_eq!(
        fx.twc().try_claim(&copier, &ex, &s2),
        trip_err(tripwire::TripError::NotFirstCommit)
    );
    // Redeploying the same wasm at a new address does not help either.
    let copy = fx.funded_exploit();
    fx.env.mock_all_auths();
    fx.commit_for(&copier, &copy, &s2);
    fx.advance(1, 5);
    fx.auth_claim(&copier, &copy, &s2);
    assert_eq!(
        fx.twc().try_claim(&copier, &copy, &s2),
        trip_err(tripwire::TripError::NotFirstCommit)
    );
    fx.auth_claim(&hunter, &ex, &s1);
    fx.twc().claim(&hunter, &ex, &s1);
    assert_eq!(fx.bal(&fx.bt, &hunter), BOUNTY);
}

#[test]
fn rejects_bounty_for_resetting_an_unseeded_decoy() {
    // Fresh fleet, decoy never seeded: the old attack deposited (1,3), exited and
    // re-deposited (1,1) to fake a fall in value per share. Locked liquidity stops it.
    let fx = setup(2, Live::V2);
    let fresh = fx
        .twc()
        .rotate_decoy(&fx.amm_args(), &BytesN::from_array(&fx.env, &[5u8; 32]));
    let thief = Address::generate(&fx.env);
    fx.mint(&fx.ta, &thief, 10);
    fx.mint(&fx.tb, &thief, 10);
    let p = pool::Client::new(&fx.env, &fresh);
    assert_eq!(
        p.try_deposit(&thief, &1, &3, &0),
        Err(Ok(pool::PoolError::ZeroAmount)),
        "below locked minimum"
    );
    // A real first deposit locks MIN_LIQUIDITY shares that nobody can withdraw.
    fx.mint(&fx.ta, &thief, 1_000_000);
    fx.mint(&fx.tb, &thief, 1_000_000);
    let minted = p.deposit(&thief, &1_000_000, &1_000_000, &0);
    p.withdraw(&thief, &minted);
    let (_, _, s) = p.state();
    assert_eq!(s, 1_000, "supply never returns to zero");
    // Re-depositing at another ratio now mints proportionally: value per share cannot fall.
    let before = p.decoy_health();
    fx.mint(&fx.ta, &thief, 1);
    fx.mint(&fx.tb, &thief, 1);
    p.deposit(&thief, &1, &1, &0);
    let after = p.decoy_health();
    assert!(
        after.0.mul(&before.1) >= before.0.mul(&after.1),
        "health did not fall"
    );
}

#[test]
fn rejects_deposit_below_min_shares() {
    let fx = setup(2, Live::V2);
    let lp = Address::generate(&fx.env);
    fx.mint(&fx.ta, &lp, DECOY_A);
    fx.mint(&fx.tb, &lp, DECOY_B);
    assert_eq!(
        fx.pool(1).try_deposit(&lp, &DECOY_A, &DECOY_B, &i128::MAX),
        Err(Ok(pool::PoolError::Slippage))
    );
}

#[test]
fn rejects_exploit_that_is_not_a_wasm_contract() {
    let fx = setup(2, Live::V1);
    let hunter = Address::generate(&fx.env);
    // A stellar asset contract has no wasm hash to bind a commit to.
    let sac = fx.ta.clone();
    let salt = BytesN::from_array(&fx.env, &[3u8; 32]);
    let c = fx.twc().commitment_of(&hunter, &sac, &salt);
    fx.twc()
        .commit(&hunter, &c, &BytesN::from_array(&fx.env, &[0u8; 32]));
    fx.advance(1, 5);
    fx.auth_claim(&hunter, &sac, &salt);
    assert_eq!(
        fx.twc().try_claim(&hunter, &sac, &salt),
        trip_err(tripwire::TripError::NotWasmExploit)
    );
}

fn claim_to(
    fx: &Fx,
    hunter: &Address,
    ex: &Address,
    signed: &MuxedAddress,
    sent: &MuxedAddress,
) -> TryRes<()> {
    let salt = BytesN::from_array(&fx.env, &[9u8; 32]);
    fx.commit_for(hunter, ex, &salt);
    fx.advance(1, 5);
    fx.env.set_auths(&[]);
    fx.env.mock_auths(&[MockAuth {
        address: hunter,
        invoke: &MockAuthInvoke {
            contract: &fx.tw,
            fn_name: "claim_to",
            args: (hunter, ex, &salt, signed).into_val(&fx.env),
            sub_invokes: &[],
        },
    }]);
    fx.twc().try_claim_to(hunter, ex, &salt, sent)
}

#[test]
fn claim_to_pays_a_muxed_contract_address_and_freezes() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    // An exchange's deposit address for this hunter: a contract plus a muxed id (a W address).
    let exchange = Address::generate(&fx.env);
    let to = MuxedAddress::new(&exchange, 7);

    assert_eq!(claim_to(&fx, &hunter, &ex, &to, &to), Ok(Ok(())));

    let claimed = tripwire::Claimed {
        hunter: hunter.clone(),
        exploit: ex.clone(),
        decoy: fx.fleet[0].clone(),
        bounty: BOUNTY,
        paid_to: exchange.clone(),
        paid_to_id: Some(7),
    };
    assert!(fx
        .env
        .events()
        .all()
        .events()
        .contains(&claimed.to_xdr(&fx.env, &fx.tw)));
    assert_eq!(fx.bal(&fx.bt, &exchange), BOUNTY);
    assert_eq!(fx.bal(&fx.bt, &hunter), 0);
    assert!(fx.versions().iter().all(|v| *v == 99));
}

#[test]
fn rejects_claim_to_with_a_destination_the_hunter_did_not_sign() {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    let signed = MuxedAddress::new(Address::generate(&fx.env), 7);
    let thief = MuxedAddress::new(Address::generate(&fx.env), 7);

    assert!(claim_to(&fx, &hunter, &ex, &signed, &thief).is_err());
    assert_eq!(fx.twc().status(), tripwire::Status::Armed);
    assert_eq!(fx.bal(&fx.bt, &fx.tw), BOUNTY);
}
