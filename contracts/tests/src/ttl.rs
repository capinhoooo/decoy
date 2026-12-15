//! Keepalive: bump extends every entry the fleet needs to stay callable.

use crate::*;
use soroban_sdk::testutils::Deployer as _;

#[test]
fn bump_extends_tag_pools_and_checkpoints_without_auth() {
    let fx = setup(3, Live::V1);
    fx.env.ledger().set_max_entry_ttl(3_110_400);
    let tag = String::from_str(&fx.env, "decoy-pool");
    let tag_ttl = || {
        fx.env
            .as_contract(&fx.tw, || fx.env.executable_refs().get_ttl(&tag))
    };
    // Let every entry run down to under a day, then bump.
    fx.advance(6 * 17_280 + 100, 0);
    assert!(tag_ttl() < 17_280);
    fx.env.set_auths(&[]);
    fx.twc().bump();

    let week = 7 * 17_280;
    assert_eq!(tag_ttl(), week, "tag entry back to a week");
    assert_eq!(
        fx.env.deployer().get_contract_instance_ttl(&fx.fleet[1]),
        week
    );
    assert_eq!(fx.env.deployer().get_contract_code_ttl(&fx.fleet[1]), week);
    assert_eq!(fx.env.deployer().get_contract_instance_ttl(&fx.tw), week);
}

#[test]
fn hot_paths_never_prepay_more_than_a_week_of_rent() {
    let fx = setup(2, Live::V1);
    fx.env.ledger().set_max_entry_ttl(3_110_400);
    fx.twc().bump();
    fx.twc().poke(&fx.fleet[1]);
    assert!(fx.env.deployer().get_contract_instance_ttl(&fx.tw) <= 7 * 17_280);
    assert!(fx.env.deployer().get_contract_code_ttl(&fx.fleet[0]) <= 7 * 17_280);
}

#[test]
fn freeze_still_works_after_weeks_of_quiet_with_only_keepalive() {
    let fx = setup(3, Live::V1);
    // Three weeks with no activity except the keeper's bump. Without the sentinel,
    // the frozen build's code would archive and the freeze below would fail.
    for _ in 0..3 {
        fx.advance(6 * 17_280 + 100, 6 * 86_400);
        fx.env.set_auths(&[]);
        fx.twc().bump();
    }
    let sentinel = fx.twc().sentinel();
    assert_eq!(
        fx.env.deployer().get_contract_code_ttl(&sentinel),
        7 * 17_280
    );
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_exploit();
    assert_eq!(fx.try_commit_and_claim(&hunter, &ex), Ok(Ok(())));
    assert!(fx.versions().iter().all(|v| *v == 99));
}
