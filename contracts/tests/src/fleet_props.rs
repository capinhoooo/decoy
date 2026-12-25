//! Stateful property test over the whole fleet: random sequences of trades, pokes,
//! breach trips, empty claims and real claims. Pattern from the official guide's
//! "Fuzz a Sequence of Calls": developers.stellar.org/docs/build/guides/testing/fuzzing

use crate::*;
use arbitrary::Arbitrary;
use proptest::prelude::*;
use proptest_arbitrary_interop::arb;

const POOLS: u32 = 3;

#[derive(Arbitrary, Debug, Clone)]
enum Act {
    Trade {
        pool: u8,
        a_for_b: bool,
        amt: u16,
    },
    Poke {
        pool: u8,
    },
    TripBreach {
        pool: u8,
    },
    /// An exploit that does nothing: never worth a bounty.
    EmptyClaim,
    /// The reference exploit against the live v1 bug.
    RealClaim,
    Advance {
        ledgers: u8,
    },
}

struct Run {
    fx: Fx,
    trader: Address,
    hunter: Address,
    paid: i128,
    frozen_at: Option<usize>,
}

impl Run {
    fn new() -> Self {
        let fx = setup(POOLS, Live::V1);
        let trader = Address::generate(&fx.env);
        let hunter = Address::generate(&fx.env);
        Run {
            fx,
            trader,
            hunter,
            paid: 0,
            frozen_at: None,
        }
    }

    fn armed(&self) -> bool {
        matches!(self.fx.twc().status(), tripwire::Status::Armed)
    }

    /// Commit and claim with try_ calls only: a refused commit is a valid outcome.
    fn claim(&mut self, exploit: &Address) -> bool {
        let fx = &self.fx;
        let salt = BytesN::from_array(&fx.env, &[42u8; 32]);
        fx.env.mock_all_auths();
        let c = fx.twc().commitment_of(&self.hunter, exploit, &salt);
        let _ = fx.twc().try_commit(&self.hunter, &c, &wasm_of(exploit));
        fx.advance(1, 5);
        fx.auth_claim(&self.hunter, exploit, &salt);
        matches!(fx.twc().try_claim(&self.hunter, exploit, &salt), Ok(Ok(())))
    }

    fn step(&mut self, i: usize, act: &Act) -> Result<(), TestCaseError> {
        let was_armed = self.armed();
        let pick = |p: u8| (p as u32 % POOLS) as usize;
        match act {
            Act::Trade { pool, a_for_b, amt } => {
                let amt = 1_0000000 + *amt as i128 * 1_000_000;
                let token = if *a_for_b { &self.fx.ta } else { &self.fx.tb };
                self.fx.mint(token, &self.trader, amt);
                let _ = self
                    .fx
                    .pool(pick(*pool))
                    .try_swap(&self.trader, a_for_b, &amt, &0);
            }
            Act::Poke { pool } => {
                self.fx.env.mock_all_auths();
                let _ = self.fx.twc().try_poke(&self.fx.fleet[pick(*pool)]);
            }
            Act::TripBreach { pool } => {
                self.fx.env.mock_all_auths();
                let r = self.fx.twc().try_trip_breach(&self.fx.fleet[pick(*pool)]);
                prop_assert!(r.is_err(), "step {i}: honest traffic never trips a breach");
            }
            Act::EmptyClaim => {
                let ex = self.fx.fixture(3, 0, 0, None);
                prop_assert!(!self.claim(&ex), "step {i}: an empty exploit was paid");
            }
            Act::RealClaim => {
                let ex = self.fx.funded_exploit();
                if self.claim(&ex) {
                    prop_assert!(was_armed, "step {i}: paid while frozen");
                    self.paid += BOUNTY;
                    self.frozen_at = Some(i);
                }
            }
            Act::Advance { ledgers } => self.fx.advance(*ledgers as u32, *ledgers as u64 * 5),
        }
        self.check(i)
    }

    fn check(&self, i: usize) -> Result<(), TestCaseError> {
        let fx = &self.fx;
        prop_assert_eq!(
            fx.bal(&fx.bt, &self.hunter),
            self.paid,
            "step {}: payout",
            i
        );
        prop_assert_eq!(
            fx.bal(&fx.bt, &fx.tw) + self.paid,
            BOUNTY,
            "step {}: bounty conserved",
            i
        );
        prop_assert!(self.paid <= BOUNTY, "step {}: paid twice", i);
        let versions = fx.versions();
        if self.frozen_at.is_some() {
            prop_assert!(!self.armed(), "step {}: freeze did not stick", i);
            prop_assert_eq!(fx.twc().tag_hash(), Some(fx.h.frozen.clone()));
            prop_assert!(
                versions.iter().all(|v| *v == 99),
                "step {}: {:?}",
                i,
                versions
            );
        } else {
            prop_assert!(self.armed(), "step {}: froze without a claim", i);
            prop_assert!(
                versions.iter().all(|v| *v == 1),
                "step {}: {:?}",
                i,
                versions
            );
        }
        Ok(())
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(32))]

    #[test]
    fn fleet_pays_once_freezes_together_and_ignores_honest_traffic(
        acts in proptest::collection::vec(arb::<Act>(), 1..14)
    ) {
        let mut run = Run::new();
        for (i, act) in acts.iter().enumerate() {
            run.step(i, act)?;
        }
    }
}
