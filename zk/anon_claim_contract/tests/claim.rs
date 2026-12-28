//! End to end against the real Decoy builds: tripwire, pool_v1, pool_frozen and the
//! Registry fixture from contracts/target, plus this claimer's release Wasm. Build both
//! first (`stellar contract build` in contracts/ and here). The setup mirrors
//! contracts/tests/src/lib.rs.

mod common;

use anon_claim_contract::address_field;
use common::*;
use soroban_sdk::{
    testutils::{
        cost_estimate::{InvocationResourceLimits, NetworkInvocationResourceLimits},
        Address as _, Ledger, MockAuth, MockAuthInvoke,
    },
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, IntoVal, InvokeError, String,
};

mod claimer {
    soroban_sdk::contractimport!(file = "target/wasm32v1-none/release/anon_claim_contract.wasm");
}
#[allow(clippy::too_many_arguments)]
mod tripwire {
    soroban_sdk::contractimport!(
        file = "../../contracts/target/wasm32v1-none/release/tripwire.wasm"
    );
}
mod pool {
    soroban_sdk::contractimport!(
        file = "../../contracts/target/wasm32v1-none/release/pool_v1.wasm"
    );
}
mod registry {
    soroban_sdk::contractimport!(
        file = "../../contracts/target/wasm32v1-none/release/registry_mock.wasm"
    );
}

const POOL_V1: &[u8] =
    include_bytes!("../../../contracts/target/wasm32v1-none/release/pool_v1.wasm");
const POOL_FROZEN: &[u8] =
    include_bytes!("../../../contracts/target/wasm32v1-none/release/pool_frozen.wasm");
const PROOF: &[u8] = include_bytes!("../fixtures/zk.proof");
const NON_ZK_PROOF: &[u8] = include_bytes!("../fixtures/non_zk.proof");
const PUBLIC_INPUTS: &[u8] = include_bytes!("../fixtures/public_inputs");
const BBJS_PROOF: &[u8] = include_bytes!("../fixtures/bbjs.proof");
const CHROME_PROOF: &[u8] = include_bytes!("../fixtures/chrome.proof");

const CLAIMER_ID: [u8; 32] = [0xc1; 32];
const UNIT: i128 = 10_000_000;
const BOUNTY: i128 = 5_000 * UNIT;
const DECOY_A: i128 = 1_000 * UNIT;
const DECOY_B: i128 = 2_000 * UNIT;
const PROD_MULT: i128 = 10;
const FLEET: u32 = 3;
const COMMIT_LEDGER: u32 = 100;
/// ROOT_TTL, the claimer's and the tripwire's COMMIT_TTL.
const DAY: u32 = 17_280;

// tripwire::TripError codes that surface through claim_anon.
const NOT_ARMED: u32 = 1;
const COMMIT_TOO_FRESH: u32 = 14;
const NOT_FIRST_COMMIT: u32 = 18;

type E = claimer::AnonError;

struct Fx {
    env: Env,
    tw: Address,
    claimer: Address,
    ta: Address,
    tb: Address,
    bt: Address,
    fleet: std::vec::Vec<Address>,
    frozen_hash: BytesN<32>,
    proof: Bytes,
    pi: Bytes,
}

#[derive(Clone, Copy)]
enum Announce {
    NextLedger,
    SameLedger,
    Never,
}

impl Fx {
    fn cc(&self) -> claimer::Client<'_> {
        claimer::Client::new(&self.env, &self.claimer)
    }
    fn twc(&self) -> tripwire::Client<'_> {
        tripwire::Client::new(&self.env, &self.tw)
    }
    fn bal(&self, token: &Address, who: &Address) -> i128 {
        TokenClient::new(&self.env, token).balance(who)
    }
    fn mint(&self, token: &Address, to: &Address, amt: i128) {
        self.env.mock_all_auths();
        StellarAssetClient::new(&self.env, token).mint(to, &amt);
    }
    fn set_ledger(&self, seq: u32) {
        self.env.ledger().with_mut(|l| {
            l.sequence_number = seq;
            l.timestamp = 1_000 + seq as u64 * 5;
        });
    }
    fn wasm(&self) -> BytesN<32> {
        exploit_hash(&self.env)
    }

    /// Uploads the exploit Wasm, has the claimer deploy it and funds it with the
    /// decoy's reserves (the reference exploit deposits them).
    fn deploy_and_fund_exploit(&self) -> Address {
        self.env.deployer().upload_contract_wasm(EXPLOIT_WASM);
        let ex = self.cc().deploy_exploit(&self.wasm());
        self.mint(&self.ta, &ex, DECOY_A);
        self.mint(&self.tb, &ex, DECOY_B);
        ex
    }

    /// claim_anon with no auth mocked at all: neither hunter nor relayer signs anything.
    fn claim(&self, proof: &Bytes, pi: &Bytes, to: &Address, wasm: &BytesN<32>) -> Result<(), u32> {
        self.env.set_auths(&[]);
        match self.cc().try_claim_anon(proof, pi, to, wasm) {
            Ok(_) => Ok(()),
            Err(Ok(e)) => Err(e as u32),
            Err(Err(InvokeError::Contract(c))) => Err(c),
            Err(Err(e)) => panic!("host error {e:?}"),
        }
    }
    fn claim_fixture(&self) -> Result<(), u32> {
        self.claim(&self.proof, &self.pi, &recipient(&self.env), &self.wasm())
    }

    fn with_input(&self, i: u32, value: &BytesN<32>) -> Bytes {
        let mut pi = self.pi.clone();
        for (k, b) in value.to_array().iter().enumerate() {
            pi.set(i * 32 + k as u32, *b);
        }
        pi
    }

    /// A plain hunter's commit straight on the tripwire for its own exploit instance.
    fn direct_commit(&self, hunter: &Address, exploit: &Address, salt: &BytesN<32>) {
        self.env.mock_all_auths();
        let c = self.twc().commitment_of(hunter, exploit, salt);
        self.twc().commit(hunter, &c, &self.wasm());
    }

    fn direct_claim(
        &self,
        hunter: &Address,
        exploit: &Address,
        salt: &BytesN<32>,
    ) -> Result<(), u32> {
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
        match self.twc().try_claim(hunter, exploit, salt) {
            Ok(_) => Ok(()),
            Err(Ok(e)) => Err(e.get_code()),
            Err(Err(e)) => panic!("host error {e:?}"),
        }
    }

    fn funded_plain_exploit(&self) -> Address {
        let ex = self.env.register(EXPLOIT_WASM, ());
        self.mint(&self.ta, &ex, DECOY_A);
        self.mint(&self.tb, &ex, DECOY_B);
        ex
    }
}

fn deploy_tripwire(env: &Env, id: &Address, live: &BytesN<32>, frozen: &BytesN<32>, bt: &Address) {
    let reg = env.register(registry::WASM, ());
    env.register_at(
        id,
        tripwire::WASM,
        (
            Address::generate(env),
            String::from_str(env, "decoy-pool"),
            live.clone(),
            frozen.clone(),
            bt.clone(),
            BOUNTY,
            3_600u64,
            reg,
            String::from_str(env, "decoy-pool"),
        ),
    );
}

/// A funded, seeded fleet of 3 on pool_v1 behind the tripwire at TRIPWIRE_ID, a claimer
/// for `claimer_scope` (the tripwire, unless testing scope), the fixture's five notes
/// committed by COMMIT_LEDGER, then the announcement.
fn setup_with(announce: Announce, other_scope: bool) -> Fx {
    let env = Env::default();
    env.ledger().set_min_persistent_entry_ttl(120_960);
    env.ledger().set_min_temp_entry_ttl(720);
    env.ledger().set_max_entry_ttl(3_110_400);
    env.ledger().set_sequence_number(COMMIT_LEDGER - 10);
    env.mock_all_auths();
    let v1 = env.deployer().upload_contract_wasm(POOL_V1);
    let frozen_hash = env.deployer().upload_contract_wasm(POOL_FROZEN);
    let issuer = Address::generate(&env);
    let ta = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let tb = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let bt = env.register_stellar_asset_contract_v2(issuer).address();
    let tw = tripwire(&env);
    deploy_tripwire(&env, &tw, &v1, &frozen_hash, &bt);
    let twc = tripwire::Client::new(&env, &tw);
    let fleet: std::vec::Vec<Address> = twc
        .deploy_fleet(
            &FLEET,
            &soroban_sdk::vec![&env, ta.into_val(&env), tb.into_val(&env)],
            &BytesN::from_array(&env, &[7u8; 32]),
        )
        .iter()
        .collect();

    let scope = if other_scope {
        let other = contract_at(&env, [0x7c; 32]);
        deploy_tripwire(&env, &other, &v1, &frozen_hash, &bt);
        other
    } else {
        tw.clone()
    };
    let claimer = contract_at(&env, CLAIMER_ID);
    env.register_at(&claimer, claimer::WASM, (scope,));

    let fx = Fx {
        proof: Bytes::from_slice(&env, PROOF),
        pi: Bytes::from_slice(&env, PUBLIC_INPUTS),
        env,
        tw,
        claimer,
        ta,
        tb,
        bt,
        fleet,
        frozen_hash,
    };
    fx.mint(&fx.bt, &fx.tw, BOUNTY);
    let lp = Address::generate(&fx.env);
    for (i, p) in fx.fleet.iter().enumerate() {
        let m = if i == 0 { 1 } else { PROD_MULT };
        fx.mint(&fx.ta, &lp, DECOY_A * m);
        fx.mint(&fx.tb, &lp, DECOY_B * m);
        pool::Client::new(&fx.env, p).deposit(&lp, &(DECOY_A * m), &(DECOY_B * m), &0);
        fx.twc().poke(p);
    }

    // SameLedger: the first leaves land a ledger early, so the announcement has an older
    // root to keep, while the fixture's root is recorded in the announcement ledger.
    let ls = leaves(&fx.env);
    let (older, last) = ls.split_at(ls.len() - 1);
    if matches!(announce, Announce::SameLedger) {
        fx.set_ledger(COMMIT_LEDGER - 1);
    }
    for l in older {
        fx.cc().commit(l);
    }
    fx.set_ledger(COMMIT_LEDGER);
    fx.cc().commit(&last[0]);
    match announce {
        Announce::NextLedger => {
            fx.set_ledger(COMMIT_LEDGER + 1);
            fx.cc().announce(&fx.wasm());
        }
        Announce::SameLedger => {
            fx.cc().announce(&fx.wasm());
        }
        Announce::Never => {}
    }
    fx
}

fn setup() -> Fx {
    setup_with(Announce::NextLedger, false)
}

/// Exploit deployed and funded, ledger past the tripwire's reveal delay.
fn ready() -> Fx {
    let fx = setup();
    fx.deploy_and_fund_exploit();
    fx.set_ledger(COMMIT_LEDGER + 2);
    fx
}

#[test]
fn on_chain_tree_matches_the_proved_root() {
    let fx = setup();
    let root = fx.cc().latest_root().expect("root");
    assert_eq!(root.to_array()[..], PUBLIC_INPUTS[..32]);
    assert_eq!(fx.cc().next_index(), LEAVES);
    assert_eq!(fx.cc().root_ledger(&root), Some(COMMIT_LEDGER));
    assert_eq!(fx.cc().announced_at(&fx.wasm()), Some(COMMIT_LEDGER + 1));
}

#[test]
fn announce_commits_to_the_tripwire_as_the_claimer() {
    let fx = setup();
    let ex = fx.cc().exploit_of(&fx.wasm());
    let c = fx.twc().commitment_of(&fx.claimer, &ex, &fx.wasm());
    assert_eq!(fx.twc().committed_at(&c), Some(COMMIT_LEDGER + 1));
    // A second announcement neither moves the ledger nor recommits.
    fx.set_ledger(COMMIT_LEDGER + 5);
    fx.cc().announce(&fx.wasm());
    assert_eq!(fx.cc().announced_at(&fx.wasm()), Some(COMMIT_LEDGER + 1));
}

#[test]
fn anonymous_claim_runs_the_exploit_pays_and_freezes_the_fleet() {
    let fx = ready();
    let to = recipient(&fx.env);
    let ex = fx.cc().exploit_of(&fx.wasm());
    let prod_before: std::vec::Vec<_> = fx.fleet[1..]
        .iter()
        .map(|p| pool::Client::new(&fx.env, p).state())
        .collect();

    // Env::default() enforces the mainnet limits on this call; nothing is reset.
    let limits = InvocationResourceLimits::mainnet();
    assert_eq!(fx.claim_fixture(), Ok(()));
    let r = fx.env.cost_estimate().resources();
    let fee = fx.env.cost_estimate().fee();
    println!(
        "limits: instructions={} mem_bytes={} disk_read_entries={} write_entries={} ledger_entries={} disk_read_bytes={} write_bytes={} events={}",
        limits.instructions, limits.mem_bytes, limits.disk_read_entries, limits.write_entries,
        limits.ledger_entries, limits.disk_read_bytes, limits.write_bytes, limits.contract_events_size_bytes
    );
    println!(
        "claim_anon (verify + exploit + freeze + payout): instructions={} mem_bytes={} disk_read_entries={} memory_read_entries={} write_entries={} disk_read_bytes={} write_bytes={} events_bytes={} fee_stroops={}",
        r.instructions, r.mem_bytes, r.disk_read_entries, r.memory_read_entries, r.write_entries,
        r.disk_read_bytes, r.write_bytes, r.contract_events_size_bytes, fee.total
    );
    assert!(r.instructions < limits.instructions);

    let ledger = fx.env.ledger().sequence();
    assert_eq!(fx.bal(&fx.bt, &to), BOUNTY);
    assert_eq!(fx.bal(&fx.bt, &fx.tw), 0);
    for t in [&fx.bt, &fx.ta, &fx.tb] {
        assert_eq!(fx.bal(t, &fx.claimer), 0, "the claimer never holds funds");
    }
    assert_eq!(
        fx.twc().status(),
        tripwire::Status::Frozen(tripwire::Reason::Claimed(fx.claimer.clone()), ledger)
    );
    assert_eq!(fx.twc().tag_hash(), Some(fx.frozen_hash.clone()));
    assert!(fx.twc().versions().iter().all(|v| v == 99));
    assert_eq!(
        pool::Client::new(&fx.env, &fx.fleet[0]).state().0,
        0,
        "decoy drained"
    );
    assert_eq!(
        fx.bal(&fx.ta, &ex),
        2 * DECOY_A,
        "the exploit keeps the decoy liquidity"
    );
    let prod_after: std::vec::Vec<_> = fx.fleet[1..]
        .iter()
        .map(|p| pool::Client::new(&fx.env, p).state())
        .collect();
    assert_eq!(prod_after, prod_before, "production untouched");
    let nf = BytesN::<32>::from_array(&fx.env, &PUBLIC_INPUTS[32..64].try_into().unwrap());
    assert!(fx.cc().is_spent(&nf));
}

#[test]
fn commit_cost() {
    let fx = setup();
    fx.cc().commit(&field(&fx.env, 77));
    let r = fx.env.cost_estimate().resources();
    println!(
        "commit: instructions={} mem_bytes={} write_bytes={}",
        r.instructions, r.mem_bytes, r.write_bytes
    );
    fx.cc().announce(&field(&fx.env, 78));
    let r = fx.env.cost_estimate().resources();
    println!(
        "announce: instructions={} mem_bytes={} write_bytes={}",
        r.instructions, r.mem_bytes, r.write_bytes
    );
}

#[test]
fn replayed_nullifier_is_refused() {
    let fx = ready();
    assert_eq!(fx.claim_fixture(), Ok(()));
    assert_eq!(fx.claim_fixture(), Err(E::NullifierUsed as u32));
    assert_eq!(fx.bal(&fx.bt, &recipient(&fx.env)), BOUNTY);
}

#[test]
fn no_second_claim_after_the_freeze() {
    // Any later claim, anonymous or direct, meets a frozen fleet.
    let fx = ready();
    let hunter = Address::generate(&fx.env);
    let ex = fx.funded_plain_exploit();
    let salt = BytesN::from_array(&fx.env, &[9u8; 32]);
    fx.direct_commit(&hunter, &ex, &salt);
    assert_eq!(fx.claim_fixture(), Ok(()));
    fx.set_ledger(COMMIT_LEDGER + 3);
    assert_eq!(fx.direct_claim(&hunter, &ex, &salt), Err(NOT_ARMED));
}

/// The fixture claim proved by bb.js 6.1.0 (zk/browser): bbjs.proof on its Wasm backend in
/// Node, chrome.proof in headless Chromium (one thread, web CSP plus 'wasm-unsafe-eval' and data:, own SRS).
#[test]
fn bbjs_proofs_from_node_and_chrome_claim_like_the_cli_proof() {
    for (name, bytes) in [("bbjs", BBJS_PROOF), ("chrome", CHROME_PROOF)] {
        let fx = ready();
        let to = recipient(&fx.env);
        let proof = Bytes::from_slice(&fx.env, bytes);
        assert_eq!(proof.len(), fx.proof.len(), "{name}");
        assert_ne!(
            proof, fx.proof,
            "{name}: a fresh ZK proof, not a copy of the CLI one"
        );

        for at in [100u32, proof.len() / 2, proof.len() - 40] {
            let mut bad = proof.clone();
            bad.set(at, bad.get(at).unwrap() ^ 0x01);
            assert_eq!(
                fx.claim(&bad, &fx.pi, &to, &fx.wasm()),
                Err(E::ProofRejected as u32),
                "{name} byte {at}"
            );
        }
        assert_eq!(fx.claim(&proof, &fx.pi, &to, &fx.wasm()), Ok(()), "{name}");
        assert_eq!(fx.bal(&fx.bt, &to), BOUNTY);
        let nf = BytesN::<32>::from_array(&fx.env, &PUBLIC_INPUTS[32..64].try_into().unwrap());
        assert!(fx.cc().is_spent(&nf));
    }
}

#[test]
fn front_runner_cannot_change_the_recipient_argument() {
    let fx = ready();
    let thief = Address::generate(&fx.env);
    assert_eq!(
        fx.claim(&fx.proof, &fx.pi, &thief, &fx.wasm()),
        Err(E::RecipientMismatch as u32)
    );
}

#[test]
fn proof_does_not_verify_for_another_recipient() {
    let fx = ready();
    let thief = Address::generate(&fx.env);
    let pi = fx.with_input(2, &address_field(&fx.env, &thief));
    assert_eq!(
        fx.claim(&fx.proof, &pi, &thief, &fx.wasm()),
        Err(E::ProofRejected as u32)
    );
    assert_eq!(fx.bal(&fx.bt, &thief), 0);
}

#[test]
fn tampered_and_non_hiding_proofs_are_rejected() {
    let fx = ready();
    let to = recipient(&fx.env);
    for at in [100u32, fx.proof.len() / 2, fx.proof.len() - 40] {
        let mut proof = fx.proof.clone();
        proof.set(at, proof.get(at).unwrap() ^ 0x01);
        assert_eq!(
            fx.claim(&proof, &fx.pi, &to, &fx.wasm()),
            Err(E::ProofRejected as u32),
            "byte {at}"
        );
    }
    let short = fx.proof.slice(..fx.proof.len() - 32);
    assert_eq!(
        fx.claim(&short, &fx.pi, &to, &fx.wasm()),
        Err(E::ProofRejected as u32)
    );
    let non_zk = Bytes::from_slice(&fx.env, NON_ZK_PROOF);
    assert_eq!(
        fx.claim(&non_zk, &fx.pi, &to, &fx.wasm()),
        Err(E::ProofRejected as u32)
    );
}

#[test]
fn proof_for_another_exploit_is_refused() {
    let fx = ready();
    let other = field(&fx.env, 0xbad);
    fx.set_ledger(COMMIT_LEDGER + 3);
    fx.env.mock_all_auths();
    fx.cc().announce(&other);
    fx.set_ledger(COMMIT_LEDGER + 4);
    assert_eq!(
        fx.claim(&fx.proof, &fx.pi, &recipient(&fx.env), &other),
        Err(E::ExploitMismatch as u32)
    );
}

#[test]
fn proof_for_another_tripwire_is_refused() {
    let fx = setup_with(Announce::NextLedger, true);
    fx.set_ledger(COMMIT_LEDGER + 2);
    assert_eq!(fx.claim_fixture(), Err(E::ScopeMismatch as u32));
}

#[test]
fn unknown_root_is_refused() {
    let fx = ready();
    let pi = fx.with_input(0, &field(&fx.env, 12345));
    assert_eq!(
        fx.claim(&fx.proof, &pi, &recipient(&fx.env), &fx.wasm()),
        Err(E::UnknownRoot as u32)
    );
}

#[test]
fn root_from_the_announcement_ledger_is_too_new() {
    // A copier who commits once the hash is public has a root no older than the announcement.
    let fx = setup_with(Announce::SameLedger, false);
    fx.deploy_and_fund_exploit();
    fx.set_ledger(COMMIT_LEDGER + 2);
    assert_eq!(fx.claim_fixture(), Err(E::RootTooNew as u32));
}

#[test]
fn claim_needs_an_announcement() {
    let fx = setup_with(Announce::Never, false);
    fx.set_ledger(COMMIT_LEDGER + 2);
    assert_eq!(fx.claim_fixture(), Err(E::NotAnnounced as u32));
    assert_eq!(
        fx.cc().try_deploy_exploit(&fx.wasm()),
        Err(Ok(E::NotAnnounced))
    );
}

#[test]
fn claim_in_the_announcement_ledger_is_too_fresh_for_the_tripwire() {
    let fx = setup();
    fx.deploy_and_fund_exploit();
    assert_eq!(fx.claim_fixture(), Err(COMMIT_TOO_FRESH));
}

#[test]
fn copier_who_committed_the_hash_first_on_the_tripwire_wins() {
    // Only possible if the copier knew the Wasm hash before the announcement.
    let env_fx = setup_with(Announce::Never, false);
    let fx = env_fx;
    let copier = Address::generate(&fx.env);
    let ex = fx.funded_plain_exploit();
    let salt = BytesN::from_array(&fx.env, &[3u8; 32]);
    fx.direct_commit(&copier, &ex, &salt);
    fx.set_ledger(COMMIT_LEDGER + 1);
    fx.env.mock_all_auths();
    fx.cc().announce(&fx.wasm());
    fx.deploy_and_fund_exploit();
    fx.set_ledger(COMMIT_LEDGER + 2);
    assert_eq!(fx.claim_fixture(), Err(NOT_FIRST_COMMIT));
    let nf = BytesN::<32>::from_array(&fx.env, &PUBLIC_INPUTS[32..64].try_into().unwrap());
    assert!(
        !fx.cc().is_spent(&nf),
        "the failed claim reverts the nullifier too"
    );
    assert_eq!(fx.direct_claim(&copier, &ex, &salt), Ok(()));
    assert_eq!(fx.bal(&fx.bt, &copier), BOUNTY);
}

#[test]
fn copier_who_commits_after_the_announcement_loses() {
    let fx = ready();
    let copier = Address::generate(&fx.env);
    let ex = fx.funded_plain_exploit();
    let salt = BytesN::from_array(&fx.env, &[4u8; 32]);
    fx.direct_commit(&copier, &ex, &salt);
    fx.set_ledger(COMMIT_LEDGER + 3);
    assert_eq!(fx.direct_claim(&copier, &ex, &salt), Err(NOT_FIRST_COMMIT));
    assert_eq!(fx.claim_fixture(), Ok(()));
}

#[test]
fn malformed_public_inputs_are_refused() {
    let fx = ready();
    let to = recipient(&fx.env);
    let short = fx.pi.slice(..160);
    assert_eq!(
        fx.claim(&fx.proof, &short, &to, &fx.wasm()),
        Err(E::InvalidPublicInputs as u32)
    );
    let pi = fx.with_input(1, &BytesN::from_array(&fx.env, &[0xff; 32]));
    assert_eq!(
        fx.claim(&fx.proof, &pi, &to, &fx.wasm()),
        Err(E::NonCanonical as u32)
    );
}

#[test]
fn commit_refuses_non_canonical_leaves() {
    let fx = setup();
    let r = fx
        .cc()
        .try_commit(&BytesN::from_array(&fx.env, &[0xff; 32]));
    assert_eq!(r, Err(Ok(E::InvalidLeaf)));
}

#[test]
fn a_proof_of_another_circuit_is_refused() {
    // zk/forged_claim: anon_claim's public inputs with no statement, paying a thief.
    // With a deploy-time key, a claimer of the same Wasm accepted it and paid the bounty.
    let fx = ready();
    let thief = thief(&fx.env);
    let proof = Bytes::from_slice(&fx.env, include_bytes!("../fixtures/forged.proof"));
    let pi = Bytes::from_slice(&fx.env, include_bytes!("../fixtures/forged_public_inputs"));
    assert_eq!(
        fx.claim(&proof, &pi, &thief, &fx.wasm()),
        Err(E::ProofRejected as u32)
    );
    assert_eq!(fx.bal(&fx.bt, &thief), 0);
}

#[test]
fn the_key_cannot_be_chosen_at_deploy() {
    let env = Env::default();
    let forged = Bytes::from_slice(&env, include_bytes!("../fixtures/forged.vk"));
    let id = contract_at(&env, [0xc2; 32]);
    let deploy = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register_at(&id, claimer::WASM, (forged, tripwire(&env)));
    }));
    assert!(deploy.is_err(), "the constructor takes only the tripwire");
}

#[test]
fn a_late_announcement_keeps_its_root_alive() {
    // The last commit is 20 hours old at the announcement; its root used to expire
    // before the claim while the announcement and tripwire commit lived on (302).
    let fx = setup_with(Announce::Never, false);
    fx.set_ledger(COMMIT_LEDGER + 17_000);
    fx.cc().announce(&fx.wasm());
    fx.deploy_and_fund_exploit();
    fx.set_ledger(COMMIT_LEDGER + DAY + 20);
    assert_eq!(fx.claim_fixture(), Ok(()));
}

#[test]
fn a_commit_in_the_announcement_ledger_keeps_the_older_root_usable() {
    let fx = setup_with(Announce::Never, false);
    fx.set_ledger(COMMIT_LEDGER + 17_000);
    fx.cc().commit(&field(&fx.env, 0x5a11));
    fx.cc().announce(&fx.wasm());
    fx.deploy_and_fund_exploit();
    fx.set_ledger(COMMIT_LEDGER + DAY + 20);
    assert_eq!(fx.claim_fixture(), Ok(()));
}

#[test]
fn announce_is_refused_when_no_usable_root_is_alive() {
    let fx = setup_with(Announce::Never, false);
    fx.set_ledger(COMMIT_LEDGER + DAY + 1);
    assert_eq!(fx.cc().try_announce(&fx.wasm()), Err(Ok(E::NoUsableRoot)));
    let ex = fx.cc().exploit_of(&fx.wasm());
    let c = fx.twc().commitment_of(&fx.claimer, &ex, &fx.wasm());
    assert_eq!(
        fx.twc().committed_at(&c),
        None,
        "nothing reaches the tripwire"
    );
    assert_eq!(fx.cc().announced_at(&fx.wasm()), None);

    // An empty tree has nothing to prove against either.
    let empty = contract_at(&fx.env, [0xc3; 32]);
    fx.env.register_at(&empty, claimer::WASM, (fx.tw.clone(),));
    assert_eq!(
        claimer::Client::new(&fx.env, &empty).try_announce(&fx.wasm()),
        Err(Ok(E::NoUsableRoot))
    );
}
