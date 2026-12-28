import { afterEach, describe, expect, mock, test } from "bun:test";
import { Account, Address, Keypair, SorobanDataBuilder, StrKey, xdr } from "@stellar/stellar-sdk";
import { RelayerAuthError, assertRelayerSafe, relayerAuthViolations } from "../src/lib/auth-guard";
import { invoke, sc, server, submit } from "../src/lib/chain";
import { measure, relay } from "../src/lib/zk";

const relayer = Keypair.random();
const RELAYER = relayer.publicKey();
const CLAIMER = StrKey.encodeContract(Buffer.alloc(32, 7));
const EXPLOIT = StrKey.encodeContract(Buffer.alloc(32, 9));
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 11));
const OTHER = Keypair.random().publicKey();

/** `token.transfer(from, ...)` as the exploit would ask for it from inside claim_anon. */
const invocation = () =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(TOKEN).toScAddress(),
        functionName: "transfer",
        args: [sc.addr(RELAYER), sc.addr(EXPLOIT), sc.i128(1n)],
      }),
    ),
    subInvocations: [],
  });

const addressCreds = (who: string) =>
  new xdr.SorobanAddressCredentials({
    address: new Address(who).toScAddress(),
    nonce: 1n,
    signatureExpirationLedger: 0,
    signature: xdr.ScVal.scvVoid(),
  });

const entry = (credentials: xdr.SorobanCredentials) => new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: invocation() });
const forRelayer = () => entry(xdr.SorobanCredentials.sorobanCredentialsAddress(addressCreds(RELAYER)));
const sourceAccount = () => entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount());

describe("relayerAuthViolations", () => {
  test("no auth entries: safe", () => {
    expect(relayerAuthViolations([], CLAIMER, RELAYER)).toEqual([]);
  });

  test("a crafted address-credentials entry for the relayer is refused", () => {
    const v = relayerAuthViolations([forRelayer()], CLAIMER, RELAYER);
    expect(v).toHaveLength(1);
    expect(v[0]).toContain(`address credentials for the relayer ${RELAYER}`);
    expect(v[0]).toContain(`${TOKEN}.transfer`);
    expect(() => assertRelayerSafe([forRelayer()], CLAIMER, RELAYER, "claim_anon")).toThrow(RelayerAuthError);
  });

  test("source-account credentials are refused: the envelope signature would cover them", () => {
    expect(relayerAuthViolations([sourceAccount()], CLAIMER, RELAYER)[0]).toContain("source-account credentials");
  });

  test("the relayer under V2 or delegate credentials is refused too", () => {
    const v2 = entry(xdr.SorobanCredentials.sorobanCredentialsAddressV2(addressCreds(RELAYER)));
    const withDelegates = entry(
      xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: addressCreds(RELAYER), delegates: [] }),
      ),
    );
    expect(relayerAuthViolations([v2, withDelegates], CLAIMER, RELAYER)).toHaveLength(2);
  });

  test("any other address is refused", () => {
    const v = relayerAuthViolations([entry(xdr.SorobanCredentials.sorobanCredentialsAddress(addressCreds(OTHER)))], CLAIMER, RELAYER);
    expect(v[0]).toContain(`address credentials for ${OTHER}, not the claimer`);
  });

  test("only the claimer's own credentials pass, and not with delegate signatures", () => {
    const own = entry(xdr.SorobanCredentials.sorobanCredentialsAddress(addressCreds(CLAIMER)));
    expect(relayerAuthViolations([own], CLAIMER, RELAYER)).toEqual([]);
    const delegated = entry(
      xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: addressCreds(CLAIMER),
          delegates: [new xdr.SorobanDelegateSignature({ address: new Address(RELAYER).toScAddress(), signature: xdr.ScVal.scvVoid(), nestedDelegates: [] })],
        }),
      ),
    );
    expect(relayerAuthViolations([delegated], CLAIMER, RELAYER)[0]).toContain("delegate signature");
  });

  test("every bad entry is reported, not just the first", () => {
    expect(relayerAuthViolations([forRelayer(), sourceAccount()], CLAIMER, RELAYER)).toHaveLength(2);
  });
});

describe("relayed submits stop before signing", () => {
  const original = { getAccount: server.getAccount, simulateTransaction: server.simulateTransaction, sendTransaction: server.sendTransaction };
  afterEach(() => Object.assign(server, original));

  /** RPC stand-in: a simulation that records `auth`, and a send that must never happen when refused. */
  function fakeRpc(auth: xdr.SorobanAuthorizationEntry[]) {
    const sent = mock(async () => {
      throw new Error("SENT");
    });
    Object.assign(server, {
      getAccount: async () => new Account(RELAYER, "1"),
      simulateTransaction: async () => ({
        id: "1",
        latestLedger: 1,
        events: [],
        _parsed: true,
        minResourceFee: "100",
        transactionData: new SorobanDataBuilder(),
        result: { auth, retval: xdr.ScVal.scvVoid() },
      }),
      sendTransaction: sent,
    });
    return sent;
  }
  const op = () => invoke(CLAIMER, "claim_anon", []);

  test("relay refuses an entry for the relayer and sends nothing", async () => {
    const sent = fakeRpc([forRelayer()]);
    await expect(relay(relayer, CLAIMER, op(), "claim_anon")).rejects.toThrow(RelayerAuthError);
    expect(sent).not.toHaveBeenCalled();
  });

  test("relay refuses source-account credentials and sends nothing", async () => {
    const sent = fakeRpc([sourceAccount()]);
    await expect(relay(relayer, CLAIMER, op(), "announce")).rejects.toThrow(/source-account credentials/);
    expect(sent).not.toHaveBeenCalled();
  });

  test("measure with the guard refuses before reporting a cost", async () => {
    fakeRpc([forRelayer()]);
    const guard = (auth: xdr.SorobanAuthorizationEntry[]) => assertRelayerSafe(auth, CLAIMER, RELAYER, "claim_anon");
    await expect(measure(RELAYER, op(), "claim_anon (simulation)", guard)).rejects.toThrow(RelayerAuthError);
  });

  test("with no auth entries the relayed call goes on to send", async () => {
    const sent = fakeRpc([]);
    await expect(relay(relayer, CLAIMER, op(), "claim_anon")).rejects.toThrow("SENT");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  test("submit without a guard is unchanged (deploys and uploads from the relayer)", async () => {
    const sent = fakeRpc([sourceAccount()]);
    await expect(submit(relayer, op(), "deploy claimer")).rejects.toThrow("SENT");
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
