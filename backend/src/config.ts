import { Networks, StrKey } from '@stellar/stellar-sdk';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { z } from 'zod';

const DEFAULT_PROOFS = resolve(import.meta.dir, '../../proofs/testnet.json');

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

