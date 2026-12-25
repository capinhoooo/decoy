/**
 * Owner calls on the tripwire. After `bun run govern` the owner is a 2-of-3
 * OpenZeppelin smart account; its auth entry is signed by two governor keys.
 */
import { Address, BASE_FEE, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  Ed25519Signer,
  KNOWN_AUTH_DIGEST_SCHEMES,
  createExternalSigner,
  signAuthEntryWithSigners,
  type AuthDigestSigner,
} from "smart-account-kit";
import { KEYS, PASSPHRASE, invoke, loadKeys, readProofs, retry, server, type TxProof } from "./chain";

/** OpenZeppelin stellar-accounts v0.8.0 on testnet (smart-account-kit deployment manifest, 2026-10-25). */
export const ACCOUNT_WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
export const ED25519_VERIFIER = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
export const THRESHOLD_POLICY = "CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S";
export const DEFAULT_RULE = 0;
/** Manatee Wallet's ML-DSA verifier on testnet (MIT, stateless, no admin): reviewed, Wasm 041be009…. */
export const MLDSA_VERIFIER = "CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43";
export const MLDSA_VERIFIER_WASM = "041be009d865a6e1358c3b59d48e50348e6684d514b9e60aef4a544101c5249b";
/** The FIPS 204 context that verifier requires. */
export const MLDSA_CONTEXT = new TextEncoder().encode("manatee-wallet/v1");
/** OpenZeppelin v0.8.0 weighted-threshold policy on testnet. */
export const WEIGHTED_POLICY = "CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE";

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

export const ed25519 = (k: Kp): AuthDigestSigner => Ed25519Signer.fromSecret(k.secret(), ED25519_VERIFIER);

/**
 * An ML-DSA-65 signer for that verifier: `key_data = sha256(public_key)`, and each
 * signature is `public_key || ML-DSA.Sign(auth_digest, context)`.
 */
export function mlDsa(seed: Uint8Array, context = MLDSA_CONTEXT): AuthDigestSigner & { publicKey: Uint8Array } {
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  return {
    publicKey,
    signer: createExternalSigner(MLDSA_VERIFIER, createHash("sha256").update(publicKey).digest()),
    signAuthDigest: (digest: Buffer) =>
      Buffer.concat([publicKey, ml_dsa65.sign(digest, secretKey, { context })]),
  };
}

/** The ML-DSA seed from the git-ignored keys file, created on first use. */
export function pqSeed(): Uint8Array {
  const stored: Record<string, string> = existsSync(KEYS) ? JSON.parse(readFileSync(KEYS, "utf8")) : {};
  if (!stored.pqGovernorSeed) {
    stored.pqGovernorSeed = randomBytes(32).toString("hex");
    writeFileSync(KEYS, JSON.stringify(stored, null, 2), { mode: 0o600 });
    console.log("created ML-DSA-65 governor seed in .decoy-keys.json");
  }
  return Buffer.from(stored.pqGovernorSeed, "hex");
}

/** `contract.fn(args)` with the smart account's auth entry signed by `signers` (none: left unsigned). */
export async function asAccount(
  source: Kp,
  account: string,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  signers: AuthDigestSigner[],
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
      credentialAddress(entry) !== account || signers.length === 0
        ? entry
        : signAuthEntryWithSigners(entry, signers, {
            networkPassphrase: PASSPHRASE,
            authDigestScheme: KNOWN_AUTH_DIGEST_SCHEMES[ACCOUNT_WASM]!,
            contextRuleIds: [DEFAULT_RULE],
            expiration: latest + 100,
          }),
    ),
  );
  return Operation.invokeContractFunction({ contract, function: fn, args, auth });
}

/**
 * An owner-gated tripwire call, signed by the quorum the current owner needs:
 * ML-DSA plus two Ed25519 governors, two Ed25519 governors, or the admin key.
 */
export async function ownerCall(admin: Kp, contract: string, fn: string, args: xdr.ScVal[]): Promise<xdr.Operation> {
  const g = readProofs()?.governance;
  if (!g?.account) return invoke(contract, fn, args);
  const { governor1, governor2 } = await loadKeys(["governor1", "governor2"]);
  const quorum = [ed25519(governor1!), ed25519(governor2!)];
  if (g.mlDsa) quorum.push(mlDsa(pqSeed()));
  return asAccount(admin, g.account, contract, fn, args, quorum);
}
