/**
 * Owner calls on the tripwire. After `bun run govern` the owner is a 2-of-3
 * OpenZeppelin smart account; its auth entry is signed by two governor keys.
 */
import { Address, BASE_FEE, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners } from "smart-account-kit";
import { PASSPHRASE, invoke, loadKeys, readProofs, retry, server, type TxProof } from "./chain";

/** OpenZeppelin stellar-accounts v0.8.0 on testnet (smart-account-kit deployment manifest, 2026-10-25). */
export const ACCOUNT_WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
export const ED25519_VERIFIER = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
export const THRESHOLD_POLICY = "CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S";
export const DEFAULT_RULE = 0;

type Kp = Awaited<ReturnType<typeof loadKeys>>[string];

/** A TxProof for a transaction that already landed, read back from RPC. */
export async function proofOf(hash: string, label: string): Promise<TxProof> {
  const res = await retry(() => server.getTransaction(hash));
  if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${label}: ${hash} is ${res.status}`);
  return {
    label,
    hash,
    ledger: res.ledger,
    createdAt: res.createdAt,
    status: "SUCCESS",
    envelopeXdr: res.envelopeXdr.toXDR("base64"),
    resultXdr: res.resultXdr.toXDR("base64"),
    resultMetaXdr: res.resultMetaXdr.toXDR("base64"),
  };
}

/** The address an auth entry speaks for, across the SDK 17 credential variants. */
function credentialAddress(entry: xdr.SorobanAuthorizationEntry): string | null {
  const c = entry.credentials as any;
  const a =
    c.type === "sorobanCredentialsAddress"
      ? c.address
      : c.type === "sorobanCredentialsAddressV2"
        ? c.addressV2
        : c.type === "sorobanCredentialsAddressWithDelegates"
          ? c.addressWithDelegates.addressCredentials
          : null;
  return a ? Address.fromScAddress(a.address).toString() : null;
}

/** `contract.fn(args)` with the smart account's auth entry signed by `keys` (none: left unsigned). */
export async function asAccount(
  source: Kp,
  account: string,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  keys: Kp[],
): Promise<xdr.Operation> {
  const acct = await retry(() => server.getAccount(source.publicKey()));
  const raw = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(invoke(contract, fn, args))
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(raw));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: recording simulation failed: ${sim.error}`);
  const latest = (await server.getLatestLedger()).sequence;
  const auth = await Promise.all(
    (sim.result?.auth ?? []).map((entry) =>
      credentialAddress(entry) !== account || keys.length === 0
        ? entry
        : signAuthEntryWithSigners(
            entry,
            keys.map((k) => Ed25519Signer.fromSecret(k.secret(), ED25519_VERIFIER)),
            {
              networkPassphrase: PASSPHRASE,
              authDigestScheme: KNOWN_AUTH_DIGEST_SCHEMES[ACCOUNT_WASM]!,
              contextRuleIds: [DEFAULT_RULE],
              expiration: latest + 100,
            },
          ),
    ),
  );
  return Operation.invokeContractFunction({ contract, function: fn, args, auth });
}

/** An owner-gated tripwire call: through the smart account if governance ran, else the admin key. */
export async function ownerCall(admin: Kp, contract: string, fn: string, args: xdr.ScVal[]): Promise<xdr.Operation> {
  const account: string | undefined = readProofs()?.governance?.account;
  if (!account) return invoke(contract, fn, args);
  const { governor1, governor2 } = await loadKeys(["governor1", "governor2"]);
  return asAccount(admin, account, contract, fn, args, [governor1!, governor2!]);
}
