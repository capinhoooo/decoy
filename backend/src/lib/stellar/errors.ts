import { rpc } from '@stellar/stellar-sdk';
import { toJsonSafe } from '../json.ts';

/** TripError codes from contracts/tripwire/src/lib.rs (2200+ are OpenZeppelin Ownable). */
export const TRIP_ERRORS: Record<number, string> = {
  1: 'NotArmed',
  2: 'NotIdentical',
  3: 'ProductionAlreadyBreached',
  4: 'NotBreached',
  5: 'GreedyExploit',
  6: 'NotInFleet',
  7: 'NoBreach',
  8: 'TooEarly',
  9: 'UnpublishedWasm',
  10: 'BountyUnfunded',
  11: 'NoPending',
  12: 'FleetFull',
  13: 'NoCommit',
  14: 'CommitTooFresh',
  15: 'InvalidConfig',
  17: 'EmptyFleet',
  18: 'NotFirstCommit',
  19: 'NotWasmExploit',
  2200: 'NoPendingTransfer',
  2201: 'InvalidLiveUntilLedger',
  2203: 'TransferExpired',
};

/** Pool errors (pool-core; 1000 is OpenZeppelin Pausable). Codes 2 to 5 overlap TripError. */
export const POOL_ERRORS: Record<number, string> = {
  2: 'Slippage',
  3: 'ZeroAmount',
  4: 'Insufficient',
  5: 'TooLarge',
  1000: 'EnforcedPause',
};

/** AnonError codes from zk/anon_claim_contract/src/lib.rs; they start at 300 so they never overlap. */
export const CLAIMER_ERRORS: Record<number, string> = {
  300: 'InvalidPublicInputs',
  301: 'NonCanonical',
  302: 'UnknownRoot',
  303: 'NotAnnounced',
  304: 'RootTooNew',
  305: 'RecipientMismatch',
  306: 'ScopeMismatch',
  307: 'ExploitMismatch',
  308: 'NullifierUsed',
  309: 'ProofRejected',
  310: 'TreeFull',
  311: 'InvalidLeaf',
  312: 'InvalidVk',
  313: 'NoUsableRoot',
};

/** A simulation or transaction that the network rejected. Retrying will not help. */
export class ContractCallError extends Error {
  constructor(
    readonly method: string,
    readonly contractCode: number | null,
    readonly contractError: string | null,
    readonly diagnostics: unknown[],
    detail: string,
  ) {
    super(`${method}: ${detail}`);
    this.name = 'ContractCallError';
  }
}

const CONTRACT_ERR = /Error\(Contract, #(\d+)\)/;

/**
 * Turns a failed simulate/send/get response into a readable error. Re-entry,
 * auth and storage failures only surface as Error(Context, InvalidAction) at the
 * top level, so the last diagnostic events are kept for the logs.
 */
export function contractCallError(
  method: string,
  hostError: string,
  response: rpc.DiagnosticEventsInput | null,
  errorNames: Record<number, string> = TRIP_ERRORS,
): ContractCallError {
  let diag: rpc.DiagnosticEventInfo[] = [];
  if (response) {
    try {
      diag = rpc.inspectDiagnosticEvents(response);
    } catch {
      diag = [];
    }
  }
  const text = [hostError, ...diag.map((d) => JSON.stringify(toJsonSafe(d.data)))].join(' ');
  const m = CONTRACT_ERR.exec(text);
  const code = m ? Number(m[1]) : null;
  const name = code !== null ? (errorNames[code] ?? null) : null;
  const firstLine = hostError.split('\n')[0]?.trim() || 'failed';
  const detail = name ? `${name} (#${code})` : firstLine;
  const tail = diag.slice(-3).map((d) => toJsonSafe({ topics: d.topics, data: d.data }));
  return new ContractCallError(method, code, name, tail, detail);
}
