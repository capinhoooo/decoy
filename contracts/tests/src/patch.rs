//! Timelocked, Stellar Registry gated patches.

use crate::*;

fn frozen_fleet() -> Fx {
    let fx = setup(3, Live::V1);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(fx.try_commit_and_claim(&hunter, &ex), Ok(Ok(())));
    fx.env.mock_all_auths();
    fx
}

#[test]
fn published_patch_applies_after_delay_and_rearms_the_fleet() {
    let fx = frozen_fleet();
    fx.patch_to(&fx.h.v2.clone(), "0.2.0");
    assert_eq!(fx.twc().status(), tripwire::Status::Armed);
    assert_eq!(fx.twc().tag_hash(), Some(fx.h.v2.clone()));
    assert_eq!(fx.versions(), std::vec![2, 2, 2]);
    assert_eq!(fx.twc().pending(), None);

    // The same exploit now gets exactly its deposit back: no breach, no bounty.
    // The drained decoy is dead (shares, no reserves): deposits are refused, not trapped.
    fx.mint(&fx.ta, &fx.lp, DECOY_A);
    fx.mint(&fx.tb, &fx.lp, DECOY_B);
    assert_eq!(
        fx.pool(0).try_deposit(&fx.lp, &DECOY_A, &DECOY_B, &0),
        Err(Ok(pool::PoolError::Insufficient))
    );
    let decoy = fx
        .twc()
        .rotate_decoy(&fx.amm_args(), &BytesN::from_array(&fx.env, &[8u8; 32]));
    assert_eq!(fx.twc().fleet().get(0), Some(decoy.clone()));
    assert!(fx.twc().identical());
    fx.mint(&fx.bt, &fx.tw, BOUNTY);
    pool::Client::new(&fx.env, &decoy).deposit(&fx.lp, &DECOY_A, &DECOY_B, &0);
    fx.twc().poke(&decoy);
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(
        fx.try_commit_and_claim(&hunter, &ex),
        trip_err(tripwire::TripError::NotBreached)
    );
}

#[test]
fn rejects_apply_before_timelock() {
    let fx = frozen_fleet();
    let v = String::from_str(&fx.env, "0.2.0");
    fx.regc()
        .publish(&String::from_str(&fx.env, REG_NAME), &v, &fx.h.v2);
    fx.twc().propose_patch(&fx.h.v2, &v);
    fx.advance(1, DELAY - 1);
    assert_eq!(
        fx.twc().try_apply_patch(),
        trip_err(tripwire::TripError::TooEarly)
    );
}

#[test]
fn rejects_unpublished_hash() {
    let fx = frozen_fleet();
    fx.twc()
        .propose_patch(&fx.h.v2, &String::from_str(&fx.env, "0.2.0"));
    fx.advance(1, DELAY);
    assert_eq!(
        fx.twc().try_apply_patch(),
        trip_err(tripwire::TripError::UnpublishedWasm)
    );
    assert_eq!(fx.twc().tag_hash(), Some(fx.h.frozen.clone()));
}

#[test]
fn rejects_hash_published_under_another_version() {
    let fx = frozen_fleet();
    let name = String::from_str(&fx.env, REG_NAME);
    fx.regc()
        .publish(&name, &String::from_str(&fx.env, "0.2.0"), &fx.h.v2);
    // Proposing v1 under the v2 version string must not pass the gate.
    fx.twc()
        .propose_patch(&fx.h.v1, &String::from_str(&fx.env, "0.2.0"));
    fx.advance(1, DELAY);
    assert_eq!(
        fx.twc().try_apply_patch(),
        trip_err(tripwire::TripError::UnpublishedWasm)
    );
    // And the right hash under an unpublished version fails too.
    fx.twc()
        .propose_patch(&fx.h.v2, &String::from_str(&fx.env, "0.3.0"));
    fx.advance(1, DELAY);
    assert_eq!(
        fx.twc().try_apply_patch(),
        trip_err(tripwire::TripError::UnpublishedWasm)
    );
}

#[test]
fn rejects_non_admin_proposal_and_apply_without_pending() {
    let fx = frozen_fleet();
    assert_eq!(
        fx.twc().try_apply_patch(),
        trip_err(tripwire::TripError::NoPending)
    );
    fx.env.set_auths(&[]);
    assert!(fx
        .twc()
        .try_propose_patch(&fx.h.v2, &String::from_str(&fx.env, "0.2.0"))
        .is_err());
}

