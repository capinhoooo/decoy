import { StrKey } from '@stellar/stellar-sdk';
import type { DecodedEvent } from '../lib/stellar/events.ts';

// Every on-chain value is checked against a strict allowlist before it reaches the
// Markdown; anything else renders as OMITTED. Valid values are alphanumeric, so
// they cannot open links, HTML or code spans.
const OMITTED = '_(invalid value omitted)_';
const MAX_TRACE = 25;
const LAB = 'https://lab.stellar.org/transaction/dashboard';
// Lab's own query-string encoding of its Testnet preset (zustand-querystring, as in Lab's buildEndpointHref).
const LAB_TESTNET =
  'network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;';

export const isHash = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

export function isAddress(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    (StrKey.isValidEd25519PublicKey(v) || StrKey.isValidContract(v) || StrKey.isValidMed25519PublicKey(v))
  );
}

const isUint = (v: unknown): v is string | number =>
  (typeof v === 'string' && /^[0-9]{1,39}$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);

// Soroban symbols are at most 32 chars of [a-zA-Z0-9_].
const isSymbol = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(v);

const code = (v: unknown, ok: (x: unknown) => boolean) => (ok(v) ? `\`${String(v)}\`` : OMITTED);
const short = (v: string) => `${v.slice(0, 4)}…${v.slice(-4)}`;

/** Stroops-style integer with 7 decimals, e.g. 1000000000 -> 100. */
export function sevenDecimals(units: string): string {
  const n = BigInt(units);
  const whole = n / 10_000_000n;
  const frac = (n % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

function expertLink(net: string, v: string): string | null {
  if (StrKey.isValidContract(v)) return `https://stellar.expert/explorer/${net}/contract/${v}`;
  if (StrKey.isValidEd25519PublicKey(v)) return `https://stellar.expert/explorer/${net}/account/${v}`;
  return null;
}

export interface ReportFacts {
  /** The tripwire's `claimed` event. */
  claimed: DecodedEvent;
  /** Every indexed event of the claim transaction, in chain order. */
  txEvents: DecodedEvent[];
  /** Wasm hash of the exploit contract, if it could be read. */
  exploitWasm: string | null;
  isTestnet: boolean;
}

/** Title and Markdown body of the private report for one successful claim. Pure. */
export function buildReport({ claimed, txEvents, exploitWasm, isTestnet }: ReportFacts): {
  summary: string;
  description: string;
} {
  const d = claimed.data;
  const tx = claimed.txHash;
  if (!isHash(tx)) throw new Error('claim tx hash is not 64 hex chars');
  const net = isTestnet ? 'testnet' : 'public';
  const frozen = txEvents.find((e) => e.kind === 'fleet_frozen' && e.contract === claimed.tripwire);
  const exploit = isAddress(d.exploit) ? d.exploit : null;
  const decoy = isAddress(d.decoy) ? d.decoy : null;

  const summary = `Decoy bounty claimed: exploit ${exploit ? short(exploit) : 'unknown'} broke decoy pool ${
    decoy ? short(decoy) : 'unknown'
  } (tx ${tx.slice(0, 8)})`;

  const bounty = isUint(d.bounty)
    ? `\`${String(d.bounty)}\` base units of the bounty token (${sevenDecimals(String(d.bounty))} at 7 decimals)`
    : OMITTED;
  const paidTo = `${code(d.paid_to, isAddress)}${isUint(d.paid_to_id) ? ` (muxed id \`${String(d.paid_to_id)}\`)` : ''}`;

  const labLink = isTestnet ? `${LAB}?$=${LAB_TESTNET}&txDashboard$transactionHash=${tx};;` : LAB;
  const links = [
    `- Stellar Lab: [transaction dashboard](${labLink}) (or open ${LAB}, pick ${isTestnet ? 'Testnet' : 'the network'} and paste the hash)`,
    `- stellar.expert: [transaction](https://stellar.expert/explorer/${net}/tx/${tx})`,
  ];
  for (const [label, v] of [
    ['exploit contract', exploit],
    ['decoy pool', decoy],
    ['hunter', isAddress(d.hunter) ? d.hunter : null],
    ['payout address', isAddress(d.paid_to) ? d.paid_to : null],
  ] as const) {
    const url = v ? expertLink(net, v) : null;
    if (url) links.push(`- stellar.expert: [${label}](${url})`);
  }

  const shown = txEvents.slice(0, MAX_TRACE);
  const trace = shown.map((e, i) => {
    const who = e.contract === claimed.tripwire ? 'tripwire' : e.contract === decoy ? 'decoy pool' : 'contract';
    return `${i + 1}. ${code(e.kind, isSymbol)} from ${code(e.contract, isAddress)} (${who})`;
  });
  if (txEvents.length > shown.length) trace.push(`${shown.length + 1}. … and ${txEvents.length - shown.length} more`);

  const description = [
    '## Summary',
    '',
    `A whitehat exploit succeeded against the Decoy pool that runs your protocol's code on Stellar ${
      isTestnet ? 'testnet' : 'mainnet'
    }. The exploit contract broke the decoy pool, the bounty was paid, and every pool sharing the same executable was frozen in the same transaction. The decoy runs the same Wasm as the protected pools, so the exploit below is a working proof of concept against them.`,
    '',
    '## Claim',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Claim transaction | ${code(tx, isHash)} |`,
    `| Ledger | ${code(claimed.ledger, isUint)} |`,
    `| Closed at | \`${Number.isNaN(claimed.ts.getTime()) ? 'unknown' : claimed.ts.toISOString()}\` |`,
    `| Tripwire | ${code(claimed.tripwire, isAddress)} |`,
    `| Decoy pool | ${code(d.decoy, isAddress)} |`,
    `| Exploit contract | ${code(d.exploit, isAddress)} |`,
    `| Exploit Wasm hash | ${exploitWasm === null ? '_not available_' : code(exploitWasm, isHash)} |`,
    `| Hunter | ${code(d.hunter, isAddress)} |`,
    `| Bounty paid to | ${paidTo} |`,
    `| Bounty | ${bounty} |`,
    `| Fleet now runs (frozen Wasm) | ${frozen ? code(frozen.data.frozen_hash, isHash) : '_not indexed_'} |`,
    '',
    '## Links',
    '',
    ...links,
    '',
    '## Events in the claim transaction',
    '',
    ...(trace.length ? trace : ['_none indexed_']),
    '',
    '## Reproduce',
    '',
    '1. Open the transaction in Stellar Lab or stellar.expert to read its call trace, events and state changes.',
    `2. Simulate the exploit without signing or sending anything: \`stellar contract invoke --id ${
      exploit ?? 'EXPLOIT_ID'
    } --network ${net} --send=no -- run --target POOL_ID\`, where POOL_ID is a pool running the vulnerable Wasm.`,
    '3. In the Decoy repository, `bun run verify` checks a claim of this shape (exploit, payout and freeze in one transaction) against public testnet RPC with no key.',
    '',
    '_Filed automatically by Decoy when the claim was indexed. Values come from on-chain events; anything that failed validation is omitted._',
  ].join('\n');

  return { summary, description };
}
