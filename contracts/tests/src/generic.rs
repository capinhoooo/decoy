//! Tripwire is protocol-agnostic: a fleet of single-asset share vaults (no AMM, no
//! `state()`), wired only through `decoy_health() -> (total_assets, total_shares)`.

use crate::*;
use soroban_sdk::{vec, IntoVal};

mod vault {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/vault_mock.wasm");
}
mod vault_exploit {
    soroban_sdk::contractimport!(file = "../target/wasm32v1-none/release/vault_exploit.wasm");
}
const VAULT: &[u8] = include_bytes!("../../target/wasm32v1-none/release/vault_mock.wasm");

#[test]
fn vault_fleet_claim_pays_and_freezes_with_the_same_tripwire() {
    let env = Env::default();
    env.ledger().set_min_persistent_entry_ttl(120_960);
    env.ledger().set_max_entry_ttl(3_110_400);
    env.mock_all_auths();
    let live = env.deployer().upload_contract_wasm(VAULT);
    let frozen = env.deployer().upload_contract_wasm(POOL_FROZEN);
    let issuer = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let bt = env.register_stellar_asset_contract_v2(issuer).address();
    let reg = env.register(registry::WASM, ());
    let tw = env.register(
        tripwire::WASM,
        (
            Address::generate(&env),
            String::from_str(&env, "vault"),
            live,
            frozen,
            bt.clone(),
            BOUNTY,
            DELAY,
            reg,
            String::from_str(&env, "vault"),
        ),
    );
    let twc = tripwire::Client::new(&env, &tw);
    // The vault constructor is (asset, buggy): init_args passes it through unchanged.
    let args = vec![&env, usdc.into_val(&env), true.into_val(&env)];
    let fleet = twc.deploy_fleet(&3, &args, &BytesN::from_array(&env, &[4u8; 32]));
    StellarAssetClient::new(&env, &bt).mint(&tw, &BOUNTY);
    let lp = Address::generate(&env);
    for (i, v) in fleet.iter().enumerate() {
        let amt = if i == 0 {
            1_000_0000000
        } else {
            10_000_0000000
        };
        StellarAssetClient::new(&env, &usdc).mint(&lp, &amt);
        vault::Client::new(&env, &v).deposit(&lp, &amt);
        twc.poke(&v);
    }
    let decoy = fleet.get(0).unwrap();
    assert_eq!(
        twc.checkpoint(&decoy),
        vault::Client::new(&env, &decoy).decoy_health()
    );

    let hunter = Address::generate(&env);
    let ex = env.register(vault_exploit::WASM, ());
    StellarAssetClient::new(&env, &usdc).mint(&ex, &1_000_0000000);
    let salt = BytesN::from_array(&env, &[1u8; 32]);
    twc.commit(
        &hunter,
        &twc.commitment_of(&hunter, &ex, &salt),
        &wasm_of(&ex),
    );
    env.ledger().with_mut(|l| l.sequence_number += 1);
    twc.claim(&hunter, &ex, &salt);

    assert_eq!(TokenClient::new(&env, &bt).balance(&hunter), BOUNTY);
    assert_eq!(
        TokenClient::new(&env, &usdc).balance(&ex),
        2_000_0000000,
        "decoy vault drained"
    );
    assert!(twc.versions().iter().all(|v| v == 99), "every vault frozen");
    let _ = vault_exploit::Client::new(&env, &ex);
}
