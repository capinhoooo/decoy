/**
 * Auth checks for transactions the API signs on someone else's behalf. Mirrors
 * scripts/src/lib/auth-guard.ts: `announce`, `deploy_exploit` and `claim_anon` need no
 * signature, but the exploit runs inside them and can `require_auth` the relayer; a
 * source-account entry would then be authorized by the relayer's envelope signature alone.
 */
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

function fnName(inv: xdr.SorobanAuthorizedInvocation): string {
  const f = inv.function;
  if (f.type !== 'sorobanAuthorizedFunctionTypeContractFn') return 'contract creation';
  const c = f.contractFn;
  return `${Address.fromScAddress(c.contractAddress).toString()}.${c.functionName.toString()}`;
}

function addressCredentials(c: xdr.SorobanCredentials): { creds: xdr.SorobanAddressCredentials; delegates: number } | null {
  switch (c.type) {
    case 'sorobanCredentialsSourceAccount':
      return null;
    case 'sorobanCredentialsAddress':
      return { creds: c.address, delegates: 0 };
    case 'sorobanCredentialsAddressV2':
      return { creds: c.addressV2, delegates: 0 };
    case 'sorobanCredentialsAddressWithDelegates':
      return { creds: c.addressWithDelegates.addressCredentials, delegates: c.addressWithDelegates.delegates.length };
  }
}

/**
 * Why each entry is unacceptable; empty means safe. Only address credentials of the
 * claimer itself pass (it authorizes its own sub-calls as current contract).
 */
export function relayerAuthViolations(
  auth: readonly xdr.SorobanAuthorizationEntry[],
  claimer: string,
  relayer: string,
): string[] {
  return auth.flatMap((entry, i) => {
    const at = `entry ${i} (${fnName(entry.rootInvocation)})`;
    const a = addressCredentials(entry.credentials);
    if (!a) return [`${at}: source-account credentials, which the relayer's envelope signature would authorize`];
    const who = Address.fromScAddress(a.creds.address).toString();
    if (who === relayer) return [`${at}: address credentials for the relayer ${relayer}`];
    if (who !== claimer) return [`${at}: address credentials for ${who}, not the claimer`];
    if (a.delegates) return [`${at}: claimer credentials with ${a.delegates} delegate signature(s)`];
    return [];
  });
}

/**
 * The faucet signs exactly one thing: `token.transfer(faucet, exploit, amount)` with its
 * source account and no sub-invocations. Anything else in the simulation is refused.
 */
export function faucetAuthViolations(
  auth: readonly xdr.SorobanAuthorizationEntry[],
  expected: { token: string; from: string; to: string; amount: bigint },
): string[] {
  if (auth.length !== 1) return [`expected one auth entry, got ${auth.length}`];
  const entry = auth[0]!;
  if (entry.credentials.type !== 'sorobanCredentialsSourceAccount') {
    return ['entry 0: not source-account credentials'];
  }
  const inv = entry.rootInvocation;
  if (inv.subInvocations.length) return [`entry 0: ${inv.subInvocations.length} sub-invocation(s)`];
  const want = new xdr.InvokeContractArgs({
    contractAddress: new Address(expected.token).toScAddress(),
    functionName: 'transfer',
    args: [
      new Address(expected.from).toScVal(),
      new Address(expected.to).toScVal(),
      nativeToScVal(expected.amount, { type: 'i128' }),
    ],
  });
  if (inv.function.type !== 'sorobanAuthorizedFunctionTypeContractFn') return ['entry 0: contract creation'];
  const got = inv.function.contractFn.toXDR('base64');
  return got === want.toXDR('base64') ? [] : [`entry 0: ${fnName(inv)} is not the expected transfer`];
}
