/**
 * Refuses relayed claimer calls whose simulation asks for any signature. `announce`,
 * `deploy_exploit` and `claim_anon` need none, but the exploit runs inside them and can
 * `require_auth` a hardcoded relayer address; a source-account entry would then be
 * authorized by the relayer's envelope signature alone.
 */
import { Address, xdr } from "@stellar/stellar-sdk";

export class RelayerAuthError extends Error {
  constructor(
    readonly label: string,
    readonly violations: string[],
  ) {
    super(`${label}: refusing to sign as relayer, simulation asks for authorization:\n  ${violations.join("\n  ")}`);
    this.name = "RelayerAuthError";
  }
}

function fnName(inv: xdr.SorobanAuthorizedInvocation): string {
  const f = inv.function;
  if (f.type !== "sorobanAuthorizedFunctionTypeContractFn") return "contract creation";
  const c = f.contractFn;
  return `${Address.fromScAddress(c.contractAddress).toString()}.${c.functionName.toString()}`;
}

function addressCredentials(c: xdr.SorobanCredentials): { creds: xdr.SorobanAddressCredentials; delegates: number } | null {
  switch (c.type) {
    case "sorobanCredentialsSourceAccount":
      return null;
    case "sorobanCredentialsAddress":
      return { creds: c.address, delegates: 0 };
    case "sorobanCredentialsAddressV2":
      return { creds: c.addressV2, delegates: 0 };
    case "sorobanCredentialsAddressWithDelegates":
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

export function assertRelayerSafe(auth: readonly xdr.SorobanAuthorizationEntry[], claimer: string, relayer: string, label: string) {
  const v = relayerAuthViolations(auth, claimer, relayer);
  if (v.length) throw new RelayerAuthError(label, v);
}
