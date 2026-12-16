import pino, { type Logger } from 'pino';

/** Keys that may carry secrets or credentials anywhere in a log object. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'keeperSecret',
  '*.keeperSecret',
  'secret',
  '*.secret',
  'databaseUrl',
  '*.databaseUrl',
  'DATABASE_URL',
  '*.DATABASE_URL',
  'KEEPER_SECRET',
  '*.KEEPER_SECRET',
  'alertWebhookSecret',
  '*.alertWebhookSecret',
  'ALERT_WEBHOOK_SECRET',
  '*.ALERT_WEBHOOK_SECRET',
];

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'decoy-backend' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
  });
}

export type { Logger };
