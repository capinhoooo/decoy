import { Networks, StrKey } from '@stellar/stellar-sdk';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Severity } from './github/client.ts';
import { pkcs8Problem } from './github/jwt.ts';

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

// GitHub logins: alphanumerics and hyphens, at most 39; repo names: [A-Za-z0-9._-], at most 100.
const REPO = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/;
const GITHUB_KEYS = ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY', 'GITHUB_REPORT_REPO'] as const;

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
    // Anonymous ZK claims: a claimer and the tripwire it hunts on. Both or neither.
    ZK_CLAIMER_ID: opt(
      z
        .string()
        .refine((v) => StrKey.isValidContract(v), 'ZK_CLAIMER_ID must be a C... contract id')
        .optional(),
    ),
    ZK_TRIPWIRE_ID: opt(
      z
        .string()
        .refine((v) => StrKey.isValidContract(v), 'ZK_TRIPWIRE_ID must be a C... contract id')
        .optional(),
    ),
    // First ledger worth indexing for the claimer; defaults to its deploy ledger in proofs/zk.json.
    ZK_START_LEDGER: opt(z.coerce.number().int().min(1).max(4_294_967_295).optional()),
    // Relayer for anonymous claims (POST /v1/zk/relay/*); testnet only, off unless set.
    ZK_RELAYER_SECRET: opt(
      z
        .string()
        .refine((v) => StrKey.isValidEd25519SecretSeed(v), 'ZK_RELAYER_SECRET must be an S... seed')
        .optional(),
    ),
    // The ZK fleet's admin, which issues its test tokens; only POST /v1/zk/relay/fund uses it.
    ZK_FAUCET_SECRET: opt(
      z
        .string()
        .refine((v) => StrKey.isValidEd25519SecretSeed(v), 'ZK_FAUCET_SECRET must be an S... seed')
        .optional(),
    ),
    // Transactions per relay endpoint per UTC day, across every instance (counted in Postgres).
    ZK_RELAY_DAILY_CAP: int(50, 1, 10_000),
    // Refuse any relayed transaction whose simulated max fee is above this.
    ZK_RELAY_MAX_FEE_XLM: int(100, 1, 100_000),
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
    // Client ID (GitHub's recommendation) or numeric App ID; it only feeds the JWT iss claim.
    GITHUB_APP_ID: opt(
      z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, 'GITHUB_APP_ID must be the App client ID or numeric App ID').optional(),
    ),
    // Single-line env stores often hold the PEM with literal \n.
    GITHUB_APP_PRIVATE_KEY: opt(
      z
        .string()
        .transform((v) => v.replace(/\\n/g, '\n').trim())
        .superRefine((v, ctx) => {
          const p = pkcs8Problem(v);
          if (p) ctx.addIssue({ code: 'custom', message: `GITHUB_APP_PRIVATE_KEY ${p}` });
        })
        .optional(),
    ),
    GITHUB_REPORT_REPO: opt(
      z
        .string()
        .trim()
        .refine((v) => {
          const m = REPO.exec(v);
          return !!m && m[2] !== '.' && m[2] !== '..';
        }, 'GITHUB_REPORT_REPO must be owner/repo')
        .optional(),
    ),
    GITHUB_REPORT_SEVERITY: opt(z.enum(['critical', 'high', 'medium', 'low']).default('critical')),
    // Claims older than this are not reported, so enabling it does not file for history.
    GITHUB_REPORT_MAX_AGE_SEC: int(86_400, 0, 31_536_000),
  })
  .superRefine((c, ctx) => {
    if (c.ALERT_WEBHOOK_SECRET && !c.ALERT_WEBHOOK_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['ALERT_WEBHOOK_SECRET'],
        message: 'set without ALERT_WEBHOOK_URL',
      });
    }
    const set = GITHUB_KEYS.filter((k) => c[k] !== undefined);
    if (set.length && set.length < GITHUB_KEYS.length) {
      for (const k of GITHUB_KEYS.filter((k) => c[k] === undefined)) {
        ctx.addIssue({ code: 'custom', path: [k], message: `required when ${set.join(', ')} is set` });
      }
    }
    if (Boolean(c.ZK_CLAIMER_ID) !== Boolean(c.ZK_TRIPWIRE_ID)) {
      const missing = c.ZK_CLAIMER_ID ? 'ZK_TRIPWIRE_ID' : 'ZK_CLAIMER_ID';
      const set = c.ZK_CLAIMER_ID ? 'ZK_CLAIMER_ID' : 'ZK_TRIPWIRE_ID';
      ctx.addIssue({ code: 'custom', path: [missing], message: `required when ${set} is set` });
    } else if (c.ZK_CLAIMER_ID && c.ZK_CLAIMER_ID === c.ZK_TRIPWIRE_ID) {
      ctx.addIssue({ code: 'custom', path: ['ZK_CLAIMER_ID'], message: 'must differ from ZK_TRIPWIRE_ID' });
    }
    if (c.ZK_START_LEDGER !== undefined && !c.ZK_CLAIMER_ID) {
      ctx.addIssue({ code: 'custom', path: ['ZK_START_LEDGER'], message: 'set without ZK_CLAIMER_ID' });
    }
    for (const k of ['ZK_RELAYER_SECRET', 'ZK_FAUCET_SECRET'] as const) {
      if (!c[k]) continue;
      if (!c.ZK_CLAIMER_ID) ctx.addIssue({ code: 'custom', path: [k], message: 'set without ZK_CLAIMER_ID' });
      if (c.NETWORK_PASSPHRASE !== Networks.TESTNET) {
        ctx.addIssue({ code: 'custom', path: [k], message: 'the relayer runs on testnet only' });
      }
    }
    if (c.ZK_FAUCET_SECRET && !c.ZK_RELAYER_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['ZK_FAUCET_SECRET'], message: 'set without ZK_RELAYER_SECRET' });
    }
    // One account per role: a shared account would race on sequence numbers and link the roles on chain.
    const keys = [
      ['ZK_RELAYER_SECRET', c.ZK_RELAYER_SECRET],
      ['ZK_FAUCET_SECRET', c.ZK_FAUCET_SECRET],
      ['KEEPER_SECRET', c.KEEPER_SECRET],
    ] as const;
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const [a, va] = keys[i]!;
        const [b, vb] = keys[j]!;
        if (va && va === vb) ctx.addIssue({ code: 'custom', path: [a], message: `must differ from ${b}` });
      }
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
  /** Private vulnerability reports on GitHub; null (off) unless all three GITHUB_* keys are set. */
  github: GithubConfig | null;
  /** Anonymous ZK claims; null (off) unless ZK_CLAIMER_ID and ZK_TRIPWIRE_ID are set. */
  zk: ZkConfig | null;
}

export interface ZkConfig {
  claimerId: string;
  tripwireId: string;
  /** ZK_START_LEDGER; null falls back to the claimer's deploy ledger, then RPC retention. */
  startLedger: number | null;
  /** Relay endpoints; null (404 NOT_ENABLED) unless ZK_RELAYER_SECRET is set. */
  relay: ZkRelayConfig | null;
}

export interface ZkRelayConfig {
  relayerSecret: string;
  /** Only the fund endpoint uses it; null turns that endpoint off. */
  faucetSecret: string | null;
  dailyCap: number;
  maxFeeStroops: bigint;
}

export interface GithubConfig {
  appId: string;
  privateKey: string;
  owner: string;
  repo: string;
  severity: Severity;
  maxAgeSec: number;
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
    github: githubConfig(c),
    zk:
      c.ZK_CLAIMER_ID && c.ZK_TRIPWIRE_ID
        ? {
            claimerId: c.ZK_CLAIMER_ID,
            tripwireId: c.ZK_TRIPWIRE_ID,
            startLedger: c.ZK_START_LEDGER ?? null,
            relay: c.ZK_RELAYER_SECRET
              ? {
                  relayerSecret: c.ZK_RELAYER_SECRET,
                  faucetSecret: c.ZK_FAUCET_SECRET ?? null,
                  dailyCap: c.ZK_RELAY_DAILY_CAP,
                  maxFeeStroops: BigInt(c.ZK_RELAY_MAX_FEE_XLM) * 10_000_000n,
                }
              : null,
          }
        : null,
  };
}

function githubConfig(c: z.infer<typeof schema>): GithubConfig | null {
  const m = c.GITHUB_REPORT_REPO ? REPO.exec(c.GITHUB_REPORT_REPO) : null;
  if (!c.GITHUB_APP_ID || !c.GITHUB_APP_PRIVATE_KEY || !m?.[1] || !m[2]) return null;
  return {
    appId: c.GITHUB_APP_ID,
    privateKey: c.GITHUB_APP_PRIVATE_KEY,
    owner: m[1],
    repo: m[2],
    severity: c.GITHUB_REPORT_SEVERITY,
    maxAgeSec: c.GITHUB_REPORT_MAX_AGE_SEC,
  };
}
