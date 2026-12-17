import { createHmac } from 'node:crypto';
import type { Logger } from '../lib/logger.ts';
import type { AlertInput } from './rules.ts';

export interface WebhookConfig {
  url: string;
  secret: string | undefined;
  maxAgeSec: number;
}

export const SIGNATURE_HEADER = 'X-Decoy-Signature';
const TIMEOUT_MS = 5_000;

/** `sha256=<hex>` HMAC of the exact request body bytes. */
export function signBody(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

export function webhookBody(a: AlertInput): string {
  return JSON.stringify({
    id: a.id,
    monitorId: a.monitorId,
    severity: a.severity,
    tripwire: a.tripwire,
    eventId: a.eventId,
    ledger: a.ledger,
    occurredAt: a.occurredAt.toISOString(),
    summary: a.summary,
    data: a.data,
  });
}

