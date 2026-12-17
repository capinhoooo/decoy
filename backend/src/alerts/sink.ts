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

/**
 * Delivers alerts that were just persisted: always a log line, and a webhook
 * POST when configured and the cause is recent. Webhooks run one at a time on a
 * bounded queue with no retries, so a dead receiver can never stall the indexer
 * or build up a retry storm.
 */
export class AlertSink {
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;

  constructor(
    private readonly log: Logger,
    private readonly webhook: WebhookConfig | null,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly maxQueue = 100,
    private readonly now: () => number = Date.now,
  ) {}

  deliver(alerts: AlertInput[]): void {
    for (const a of alerts) {
      const line = {
        alert: a.monitorId,
        severity: a.severity,
        alertId: a.id,
        tripwire: a.tripwire,
        ledger: a.ledger,
        eventId: a.eventId,
        data: a.data,
      };
      if (a.severity === 'critical') this.log.error(line, `ALERT ${a.monitorId}: ${a.summary}`);
      else this.log.warn(line, `ALERT ${a.monitorId}: ${a.summary}`);
      this.enqueue(a);
    }
  }

  private enqueue(a: AlertInput): void {
    const hook = this.webhook;
    if (!hook) return;
    const ageSec = (this.now() - a.occurredAt.getTime()) / 1000;
    if (ageSec > hook.maxAgeSec) {
      this.log.debug({ alertId: a.id, ageSec }, 'alert webhook skipped: cause older than ALERT_WEBHOOK_MAX_AGE_SEC');
      return;
    }
    if (this.queued >= this.maxQueue) {
      this.log.warn({ alertId: a.id, queued: this.queued }, 'alert webhook queue full, delivery dropped (alert is stored)');
      return;
    }
    this.queued++;
    this.chain = this.chain
      .then(() => this.post(hook, a))
      .finally(() => {
        this.queued--;
      });
  }

  private async post(hook: WebhookConfig, a: AlertInput): Promise<void> {
    const body = webhookBody(a);
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-decoy-alert-id': a.id };
    if (hook.secret) headers[SIGNATURE_HEADER] = signBody(body, hook.secret);
    const target = new URL(hook.url).origin;
    try {
      const res = await this.fetchImpl(hook.url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // A redirect could carry the signed alert somewhere unvalidated.
        redirect: 'error',
      });
      if (res.ok) this.log.info({ alertId: a.id, status: res.status, target }, 'alert webhook delivered');
      else this.log.warn({ alertId: a.id, status: res.status, target }, 'alert webhook rejected');
    } catch (err) {
      this.log.warn({ alertId: a.id, target, error: (err as Error).name }, 'alert webhook failed');
    }
  }

  /** Waits for queued webhooks; used on shutdown and in tests. */
  drain(): Promise<void> {
    return this.chain;
  }
}
