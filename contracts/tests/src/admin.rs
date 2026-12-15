//! Ownership, with OpenZeppelin Ownable names, events and error codes.

use crate::*;

#[test]
fn ownership_transfer_needs_the_new_key_to_accept() {
    let fx = setup(2, Live::V1);
    let next = Address::generate(&fx.env);
    assert_eq!(
        fx.twc().try_accept_ownership(),
        trip_err(tripwire::TripError::NoPendingTransfer)
    );
    let until = fx.env.ledger().sequence() + 100;
    fx.twc().transfer_ownership(&next, &until);
    assert_eq!(
        fx.twc().get_owner(),
        Some(fx.admin.clone()),
        "unchanged until accepted"
    );

    fx.env.set_auths(&[]);
    assert!(
        fx.twc().try_accept_ownership().is_err(),
        "accept requires the new key"
    );
    fx.env.mock_all_auths();
    fx.twc().accept_ownership();
    assert_eq!(fx.twc().get_owner(), Some(next));
}

#[test]
fn rejects_expired_or_cancelled_transfer_and_past_deadline() {
    let fx = setup(2, Live::V1);
    let next = Address::generate(&fx.env);
    fx.advance(100, 500);
    let now = fx.env.ledger().sequence();
    assert_eq!(
        fx.twc().try_transfer_ownership(&next, &(now - 1)),
        trip_err(tripwire::TripError::InvalidLiveUntilLedger)
    );
    fx.twc().transfer_ownership(&next, &(now + 10));
    fx.twc().transfer_ownership(&next, &0);
    assert_eq!(
        fx.twc().try_accept_ownership(),
        trip_err(tripwire::TripError::NoPendingTransfer),
        "0 cancels"
    );
    fx.twc().transfer_ownership(&next, &(now + 10));
    fx.advance(11, 55);
    assert_eq!(
        fx.twc().try_accept_ownership(),
        trip_err(tripwire::TripError::TransferExpired)
    );
    let now = fx.env.ledger().sequence();
    fx.twc().transfer_ownership(&next, &(now + 10));
    fx.advance(5, 25);
    fx.twc().accept_ownership();
    assert_eq!(fx.twc().get_owner(), Some(next));
}

#[test]
fn rejects_ownership_transfer_from_non_owner() {
    let fx = setup(2, Live::V1);
    fx.env.set_auths(&[]);
    let until = fx.env.ledger().sequence() + 100;
    assert!(fx
        .twc()
        .try_transfer_ownership(&Address::generate(&fx.env), &until)
        .is_err());
}
