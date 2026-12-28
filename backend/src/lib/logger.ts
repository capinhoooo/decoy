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
  'privateKey',
  '*.privateKey',
  'GITHUB_APP_PRIVATE_KEY',
  '*.GITHUB_APP_PRIVATE_KEY',
  'token',
  '*.token',
  'relayerSecret',
  '*.relayerSecret',
  'faucetSecret',
  '*.faucetSecret',
  'ZK_RELAYER_SECRET',
  '*.ZK_RELAYER_SECRET',
  'ZK_FAUCET_SECRET',
  '*.ZK_FAUCET_SECRET',
];

// Last path segments of REDACT_PATHS, for runtimes where pino's redact (which compiles code) cannot run.
const REDACT_KEYS = new Set(['authorization', 'cookie', 'set-cookie', ...REDACT_PATHS.map((p) => p.split('.').pop()!)]);

export function censor(v: unknown, depth = 0): unknown {
  // An Error's message and stack are not enumerable, so a plain key walk logs it as {}.
  if (v instanceof Error) {
    const cause = v.cause === undefined ? undefined : censor(v.cause, depth + 1);
    return { type: v.name, message: v.message, stack: v.stack?.split('\n').slice(0, 8).join('\n'), ...(cause ? { cause } : {}) };
  }
  if (depth > 3 || typeof v !== 'object' || v === null || Array.isArray(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = REDACT_KEYS.has(k) ? '[redacted]' : censor(x, depth + 1);
  return out;
}

/** noCodegen: the runtime forbids eval (Cloudflare Workers), so redact with a plain key walk. */
export function createLogger(level: string, opts: { noCodegen?: boolean } = {}): Logger {
  return pino({
    level,
    base: { service: 'decoy-backend' },
    timestamp: pino.stdTimeFunctions.isoTime,
    ...(opts.noCodegen
      ? { formatters: { log: (o: Record<string, unknown>) => censor(o, 0) as Record<string, unknown> } }
      : { redact: { paths: REDACT_PATHS, censor: '[redacted]' } }),
  });
}

export type { Logger };
