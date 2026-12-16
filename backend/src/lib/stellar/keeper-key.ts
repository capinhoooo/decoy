import { Keypair } from '@stellar/stellar-sdk';
import type { Logger } from '../logger.ts';
import type { FundingChain, TxSigner } from './soroban.ts';

const STROOPS = 10_000_000n;
/** Kept on top of a tx's max fee: base reserve, subentries and the next small txs. */
const FEE_MARGIN = 100n * STROOPS;
/** Each friendbot account brings about 10,000 XLM; cap the rounds per top-up. */
const MAX_TOPUPS = 5;

const xlm = (stroops: bigint) => (Number(stroops) / 1e7).toFixed(2);

/**
 * The keeper's signer. KEEPER_SECRET if set; otherwise, on testnet only, an
 * ephemeral key funded by friendbot. Only the public key is ever logged.
 * Resolved lazily so nothing is funded until a tripwire exists.
 */
export class KeeperKey {
  private signer: TxSigner | null = null;
  // Kept across failed fundings so a retry reuses one account instead of minting new ones.
  private ephemeral: Keypair | null = null;
  private warned = false;
  // Keeper and keepalive can ask at the same time; only one may fund the account.
  private inflight: Promise<TxSigner | null> | null = null;

  constructor(
    private readonly secret: string | undefined,
    private readonly isTestnet: boolean,
    private readonly chain: FundingChain,
    private readonly log: Logger,
    private readonly minBalanceStroops: bigint,
  ) {}

  get(): Promise<TxSigner | null> {
    if (this.signer) return Promise.resolve(this.signer);
    this.inflight ??= this.resolve().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async resolve(): Promise<TxSigner | null> {
    let keypair: Keypair;
    if (this.secret) {
      keypair = Keypair.fromSecret(this.secret);
    } else if (this.isTestnet) {
      if (!this.ephemeral) {
        this.ephemeral = Keypair.random();
        this.log.info({ keeper: this.ephemeral.publicKey() }, 'no KEEPER_SECRET, using an ephemeral testnet key');
      }
      keypair = this.ephemeral;
    } else {
      if (!this.warned) this.log.warn('no KEEPER_SECRET off testnet, keeper writes are disabled');
      this.warned = true;
      return null;
    }
    const pk = keypair.publicKey();
    if (!(await this.chain.accountExists(pk))) {
      if (!this.isTestnet) throw new Error(`keeper account ${pk} does not exist; fund it first`);
      await this.chain.friendbot(pk);
      this.log.info({ keeper: pk }, 'keeper account funded by friendbot');
    }
    this.signer = { keypair, ensureFunds: (fee) => this.ensureFunds(pk, fee) };
    return this.signer;
  }

  /**
   * Keeps the balance above both the configured floor and the next tx's max fee.
   * On testnet it merges fresh friendbot accounts in; elsewhere it fails loudly.
   */
  async ensureFunds(pk: string, feeStroops: bigint): Promise<void> {
    const want = feeStroops + FEE_MARGIN > this.minBalanceStroops ? feeStroops + FEE_MARGIN : this.minBalanceStroops;
    let balance = (await this.chain.nativeBalance(pk)) ?? 0n;
    if (balance >= want) return;
    if (!this.isTestnet) {
      throw new Error(`keeper ${pk} holds ${xlm(balance)} XLM, needs ${xlm(want)} XLM: fund it`);
    }
    for (let i = 0; i < MAX_TOPUPS && balance < want; i++) {
      const donor = Keypair.random();
      await this.chain.friendbot(donor.publicKey());
      await this.chain.mergeInto(donor, pk);
      balance = (await this.chain.nativeBalance(pk)) ?? 0n;
      this.log.info({ keeper: pk, balanceXlm: xlm(balance), wantXlm: xlm(want) }, 'keeper topped up via friendbot');
    }
    if (balance < want) {
      throw new Error(`keeper ${pk} still holds ${xlm(balance)} XLM after top-ups, needs ${xlm(want)} XLM`);
    }
  }
}
