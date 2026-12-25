import { Networks, StrKey } from '@stellar/stellar-sdk';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// import.meta.url, not Bun's import.meta.dir: Netlify Functions run this on Node.
const DEFAULT_PROOFS = fileURLToPath(new URL('../../proofs/testnet.json', import.meta.url));

// Compose passes unset variables as empty strings; treat them as absent.
const opt = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema);

const bool = (def: boolean) =>
  opt(
    z
      .enum(['true', 'false', '1', '0'])
      .default(def ? 'true' : 'false')
      .transform((v) => v === 'true' || v === '1'),
  );

const int = (def: number, min: number, max: number) =>
  opt(z.coerce.number().int().min(min).max(max).default(def));

const origin = z
  .string()
  .trim()
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v;
    } catch {
      return false;
    }
  }, 'each CORS origin must be a bare origin like https://app.example.com');

// http is only acceptable to the machine itself; host.docker.internal is the host seen from a container.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'host.docker.internal']);

/** https anywhere, http only to a local receiver; no credentials in the URL. */
export function webhookUrlProblem(v: string): string | null {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return 'must be an absolute URL';
  }
  if (u.username || u.password) return 'must not embed credentials; use ALERT_WEBHOOK_SECRET';
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname)) return null;
  return 'must use https (http is allowed only for localhost or host.docker.internal)';
}

// proxy-addr's named ranges, accepted by Fastify's trustProxy list.
const PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

export function isProxyEntry(v: string): boolean {
  if (PROXY_NAMES.has(v)) return true;
  const [ip, prefix, extra] = v.split('/');
  if (!ip || extra !== undefined) return false;
  const family = isIP(ip);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^[0-9]{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

const schema = z
  .object({
    NODE_ENV: opt(z.enum(['development', 'production', 'test']).default('development')),
    APP_PORT: int(3700, 1, 65535),
    // Loopback by default; the container sets 0.0.0.0.
    HOST: opt(z.string().default('127.0.0.1')),
    LOG_LEVEL: opt(
      z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    ),
    DATABASE_URL: z
      .string({ error: 'DATABASE_URL is required' })
      .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgresql:// URL'),
    CORS_ORIGINS: opt(z.string().default('http://localhost:3200')).transform((v, ctx) => {
      const list = v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const o of list) {
        const r = origin.safeParse(o);
        if (!r.success) ctx.addIssue({ code: 'custom', message: `invalid origin "${o}"` });
      }
      return list;
    }),
    // Proxy IPs/CIDRs whose X-Forwarded-For is believed. Never "true": that lets any
    // client pick its own rate-limit key.
    TRUST_PROXY: opt(z.string().default('')).transform((v, ctx) => {
      const list = v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const e of list) {
        if (!isProxyEntry(e)) {
          ctx.addIssue({
            code: 'custom',
            message: `"${e}" is not an IP, CIDR or loopback/linklocal/uniquelocal`,
          });
        }
      }
      return list;
    }),
    RATE_LIMIT_MAX: int(120, 1, 100_000),
    RPC_URL: opt(z.url().default('https://soroban-testnet.stellar.org')),
    NETWORK_PASSPHRASE: opt(z.string().min(1).default(Networks.TESTNET)),
    TRIPWIRE_ID: opt(
      z
        .string()
        .refine((v) => StrKey.isValidContract(v), 'TRIPWIRE_ID must be a C... contract id')
        .optional(),
    ),
    PROOFS_PATH: opt(z.string().default(DEFAULT_PROOFS)),
    KEEPER_ENABLED: bool(true),
    KEEPER_SECRET: opt(
      z
        .string()
        .refine((v) => StrKey.isValidEd25519SecretSeed(v), 'KEEPER_SECRET must be an S... seed')
        .optional(),
    ),
    // Below this the keeper tops itself up from friendbot (testnet) before sending.
    KEEPER_MIN_XLM: int(1_000, 0, 1_000_000),
    POKE_INTERVAL_SEC: int(300, 10, 86_400),
    EVENTS_INTERVAL_SEC: int(10, 2, 3_600),
    KEEPALIVE_INTERVAL_SEC: int(21_600, 60, 2_592_000),
    CACHE_TTL_MS: int(5_000, 0, 600_000),
    // How long an expired read may still be served while it refreshes in the background.
    CACHE_STALE_MS: int(60_000, 0, 600_000),
    ALERT_WEBHOOK_URL: opt(
      z
        .string()
        .superRefine((v, ctx) => {
          const p = webhookUrlProblem(v);
          if (p) ctx.addIssue({ code: 'custom', message: `ALERT_WEBHOOK_URL ${p}` });
        })
        .optional(),
    ),
    ALERT_WEBHOOK_SECRET: opt(
      z.string().min(16, 'ALERT_WEBHOOK_SECRET must be at least 16 characters').optional(),
    ),
    // Webhooks go out only for events this recent, so a first sync does not page on history.
    ALERT_WEBHOOK_MAX_AGE_SEC: int(3_600, 0, 31_536_000),
  })
  .superRefine((c, ctx) => {
    if (c.ALERT_WEBHOOK_SECRET && !c.ALERT_WEBHOOK_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['ALERT_WEBHOOK_SECRET'],
        message: 'set without ALERT_WEBHOOK_URL',
      });
    }
    const u = new URL(c.RPC_URL);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !local) {
      ctx.addIssue({ code: 'custom', path: ['RPC_URL'], message: 'RPC_URL must use https' });
    }
  });

export interface Config {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string;
  corsOrigins: string[];
  /** Empty means no proxy is trusted. */
  trustProxy: string[];
  rateLimitMax: number;
  rpcUrl: string;
  rpcAllowHttp: boolean;
  networkPassphrase: string;
  isTestnet: boolean;
  tripwireId: string | undefined;
  proofsPath: string;
  keeperEnabled: boolean;
  keeperSecret: string | undefined;
  keeperMinStroops: bigint;
  pokeIntervalSec: number;
  eventsIntervalSec: number;
  keepaliveIntervalSec: number;
  cacheTtlMs: number;
  cacheStaleMs: number;
  alertWebhookUrl: string | undefined;
  alertWebhookSecret: string | undefined;
  alertWebhookMaxAgeSec: number;
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`invalid configuration:\n  ${issues.join('\n  ')}`);
    this.name = 'ConfigError';
  }
}

/** Parses the environment once at startup; throws ConfigError listing every problem. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) {
    throw new ConfigError(
      r.error.issues.map((i) => `${i.path.join('.') || '(env)'}: ${i.message}`),
    );
  }
  const c = r.data;
  return {
    nodeEnv: c.NODE_ENV,
    port: c.APP_PORT,
    host: c.HOST,
    logLevel: c.LOG_LEVEL,
    databaseUrl: c.DATABASE_URL,
    corsOrigins: c.CORS_ORIGINS,
    trustProxy: c.TRUST_PROXY,
    rateLimitMax: c.RATE_LIMIT_MAX,
    rpcUrl: c.RPC_URL,
    rpcAllowHttp: new URL(c.RPC_URL).protocol === 'http:',
    networkPassphrase: c.NETWORK_PASSPHRASE,
    isTestnet: c.NETWORK_PASSPHRASE === Networks.TESTNET,
    tripwireId: c.TRIPWIRE_ID,
    proofsPath: resolve(c.PROOFS_PATH),
    keeperEnabled: c.KEEPER_ENABLED,
    keeperSecret: c.KEEPER_SECRET,
    keeperMinStroops: BigInt(c.KEEPER_MIN_XLM) * 10_000_000n,
    pokeIntervalSec: c.POKE_INTERVAL_SEC,
    eventsIntervalSec: c.EVENTS_INTERVAL_SEC,
    keepaliveIntervalSec: c.KEEPALIVE_INTERVAL_SEC,
    cacheTtlMs: c.CACHE_TTL_MS,
    cacheStaleMs: c.CACHE_STALE_MS,
    alertWebhookUrl: c.ALERT_WEBHOOK_URL,
    alertWebhookSecret: c.ALERT_WEBHOOK_SECRET,
    alertWebhookMaxAgeSec: c.ALERT_WEBHOOK_MAX_AGE_SEC,
  };
}
