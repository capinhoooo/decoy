//! claim: the hack is the off switch.

use crate::*;
use soroban_sdk::{testutils::Events as _, Event};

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

