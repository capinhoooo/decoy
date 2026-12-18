import { afterEach, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { Address, contract, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { FastifyInstance } from 'fastify';
import live from './fixtures/live-events.json';
import spec from './fixtures/tripwire-spec.json';
import { TTL_ALERT_LEDGERS, alertsForEvents, tagChangeAlert, ttlAlert, type AlertInput } from '../src/alerts/rules.ts';
import { AlertSink, SIGNATURE_HEADER, signBody, webhookBody } from '../src/alerts/sink.ts';
import { loadConfig, webhookUrlProblem } from '../src/config.ts';
import { createLogger } from '../src/lib/logger.ts';
import { decodeEvent, rawEventFrom, type DecodedEvent } from '../src/lib/stellar/events.ts';
import type { Soroban } from '../src/lib/stellar/soroban.ts';
import { createEventsIndexer, cursorBefore } from '../src/workers/events.ts';
import { FakeDeployments, FakeEvents, FakeStore, capturingLogger, contractId, makeApp } from './helpers.ts';

const SPEC = new contract.Spec(spec.spec);
const TW = live.tripwire;
const silent = createLogger('silent');
const decoded = live.events.map((e) => decodeEvent(rawEventFrom(e), TW, SPEC));
const NOW = Date.parse('2026-12-23T12:00:00Z');

/** Encodes a tripwire event exactly as #[contractevent] does (prefix topic, map data), then decodes it. */
function encodeEvent(name: string, fields: [string, xdr.ScVal][], ledger = 6_390_000): DecodedEvent {
  const map = xdr.ScVal.scvMap(
    [...fields].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })),
  );
  const id = `${((BigInt(ledger) << 32n) + 4096n).toString().padStart(19, '0')}-0000000000`;
  return decodeEvent(
    { id, contractId: TW, topic: [xdr.ScVal.scvSymbol(name)], value: map, ledger, ledgerClosedAt: new Date(NOW).toISOString(), txHash: 'cd'.repeat(32) },
    TW,
    SPEC,
  );
}

const addr = (a: string) => new Address(a).toScVal();
const OWNER = 'GACWTGJYXWMQ243ZKKOBWCKPZ427WCLMI2NJ563S7NSMBPLUF5VYBRVO';
const NEW_OWNER = 'GBJK3U6EVWA3ALF5DIVJ6UH5MSCLZCSAMGRELI3HGTFS7P54QQRUIBNP';

