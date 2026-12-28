// The API over web-standard Request/Response for Cloudflare Workers, where Fastify cannot run
// (its router and validators compile code with new Function). Same routes, headers, CORS,
// rate limits and error bodies as app.ts.
import { PublicError } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';
import { serializerCompiler, validatorCompiler } from '../lib/schema-lite.ts';
import {
  alertsQuerySchema,
  alertsResponseSchema,
  commitment,
  commitmentQuerySchema,
  commitmentResponseSchema,
  errorCodes,
  eventsQuerySchema,
  eventsResponseSchema,
  health,
  healthResponseSchema,
  leavesQuerySchema,
  leavesResponseSchema,
  listAlerts,
  listEvents,
  nullifierParamsSchema,
  nullifierResponseSchema,
  proofs,
  zkLeaves,
  zkNullifier,
  zkResponseSchema,
  zkView,
  type AlertsQuery,
  type CommitmentQuery,
  type EventsQuery,
  type HandlerDeps,
  type LeavesQuery,
  type NullifierParams,
} from './handlers.ts';

export interface RouterOptions extends HandlerDeps {
  corsOrigins: string[];
  rateLimitMax: number;
  log: Logger;
  /** Injectable clock for the rate-limit window. */
  now?: () => number;
}

interface Route {
  limit?: number;
  cache?: string;
  run(query: Record<string, unknown>, params: Record<string, unknown>): Promise<{ status?: number; body: unknown }>;
  query?: (data: unknown) => { value: unknown } | { error: Error };
  params?: (data: unknown) => { value: unknown } | { error: Error };
  serialize?: (data: unknown) => string;
}

/** A route with one trailing path parameter, like Fastify's `/prefix/:name`. */
interface ParamRoute {
  prefix: string;
  name: string;
  route: Route;
}

// What @fastify/helmet sends with app.ts's CSP.
const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none';frame-ancestors 'none'",
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'origin-agent-cluster': '?1',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-dns-prefetch-control': 'off',
  'x-download-options': 'noopen',
  'x-frame-options': 'SAMEORIGIN',
  'x-permitted-cross-domain-policies': 'none',
  'x-xss-protection': '0',
};

const WINDOW_MS = 60_000;

export function createFetchRouter(o: RouterOptions): (req: Request) => Promise<Response> {
  const now = o.now ?? Date.now;
  const hits = new Map<string, { count: number; reset: number }>();
  const v = (schema: object) => validatorCompiler({ schema });
  const s = (schema: object) => serializerCompiler({ schema });

  const routes: Record<string, Route> = {
    '/health': {
      limit: 600,
      serialize: s(healthResponseSchema),
      run: () => health(o),
    },
    '/v1/status': { cache: 'public, max-age=5', run: async () => ({ body: await o.chain.status() }) },
    '/v1/fleet': { cache: 'public, max-age=5', run: async () => ({ body: await o.chain.fleet() }) },
    '/v1/events': {
      query: v(eventsQuerySchema),
      serialize: s(eventsResponseSchema),
      run: async (q) => ({ body: await listEvents(o, q as unknown as EventsQuery) }),
    },
    '/v1/alerts': {
      query: v(alertsQuerySchema),
      serialize: s(alertsResponseSchema),
      run: async (q) => ({ body: await listAlerts(o, q as unknown as AlertsQuery) }),
    },
    '/v1/errors': { cache: 'public, max-age=3600', run: async () => ({ body: errorCodes() }) },
    '/v1/verify': { cache: 'public, max-age=5', run: async () => ({ body: await o.chain.verify() }) },
    '/v1/proofs': { cache: 'public, max-age=5', run: async () => ({ body: proofs(o) }) },
    '/v1/commitment': {
      // Each call costs two simulations on the public RPC.
      limit: 20,
      query: v(commitmentQuerySchema),
      serialize: s(commitmentResponseSchema),
      run: async (q) => ({ body: await commitment(o, q as unknown as CommitmentQuery) }),
    },
    '/v1/zk': {
      cache: 'public, max-age=5',
      serialize: s(zkResponseSchema),
      run: async () => ({ body: await zkView(o) }),
    },
    '/v1/zk/leaves': {
      cache: 'public, max-age=5',
      query: v(leavesQuerySchema),
      serialize: s(leavesResponseSchema),
      run: async (q) => ({ body: await zkLeaves(o, q as unknown as LeavesQuery) }),
    },
  };

  const paramRoutes: ParamRoute[] = [
    {
      prefix: '/v1/zk/nullifier/',
      name: 'hash',
      route: {
        // Each uncached hash costs one simulation on the public RPC.
        limit: 20,
        cache: 'public, max-age=5',
        params: v(nullifierParamsSchema),
        serialize: s(nullifierResponseSchema),
        run: async (_q, p) => ({ body: await zkNullifier(o, p as unknown as NullifierParams) }),
      },
    },
  ];

  /** Exact routes first; a param route matches one non-empty segment after its prefix. */
  function match(pathname: string): { key: string; route: Route; raw?: Record<string, string> } | null {
    const exact = routes[pathname];
    if (exact) return { key: pathname, route: exact };
    for (const p of paramRoutes) {
      if (!pathname.startsWith(p.prefix)) continue;
      const seg = pathname.slice(p.prefix.length);
      if (!seg || seg.includes('/')) return null;
      return { key: `${p.prefix}:${p.name}`, route: p.route, raw: { [p.name]: seg } };
    }
    return null;
  }

  function corsHeaders(req: Request, h: Headers) {
    h.append('vary', 'Origin');
    const origin = req.headers.get('origin');
    if (origin && o.corsOrigins.includes(origin)) h.set('access-control-allow-origin', origin);
  }

  function rateLimit(key: string, max: number, h: Headers): boolean {
    const t = now();
    if (hits.size > 10_000) for (const [k, x] of hits) if (x.reset <= t) hits.delete(k);
    let e = hits.get(key);
    if (!e || e.reset <= t) {
      e = { count: 0, reset: t + WINDOW_MS };
      hits.set(key, e);
    }
    e.count++;
    const resetSec = Math.ceil((e.reset - t) / 1000);
    h.set('x-ratelimit-limit', String(max));
    h.set('x-ratelimit-remaining', String(Math.max(0, max - e.count)));
    h.set('x-ratelimit-reset', String(resetSec));
    if (e.count <= max) return true;
    h.set('retry-after', String(resetSec));
    return false;
  }

  function json(status: number, body: string, h: Headers, head: boolean): Response {
    h.set('content-type', 'application/json; charset=utf-8');
    return new Response(head ? null : body, { status, headers: h });
  }

  const error = (status: number, code: string, message: string) =>
    JSON.stringify({ statusCode: status, code, message });

  return async (req) => {
    const url = new URL(req.url);
    const h = new Headers(SECURITY_HEADERS);
    corsHeaders(req, h);
    const head = req.method === 'HEAD';

    if (req.method === 'OPTIONS') {
      if (h.has('access-control-allow-origin')) {
        h.set('access-control-allow-methods', 'GET, HEAD, OPTIONS');
        h.set('access-control-max-age', '600');
        const asked = req.headers.get('access-control-request-headers');
        if (asked) h.set('access-control-allow-headers', asked);
      }
      return new Response(null, { status: 204, headers: h });
    }

    const m = req.method === 'GET' || head ? match(url.pathname) : null;
    const route = m?.route;
    const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
    const limit = route?.limit ?? o.rateLimitMax;
    // Like @fastify/rate-limit: routes with their own limit get one bucket per route, the rest share one.
    if (!rateLimit(route?.limit ? `${ip}|${m?.key}` : `${ip}|*`, limit, h)) {
      return json(429, error(429, 'RATE_LIMITED', 'Rate limit exceeded, retry in 1 minute'), h, head);
    }
    if (!route) return json(404, error(404, 'NOT_FOUND', 'Route not found'), h, head);

    try {
      let query: Record<string, unknown> = {};
      if (route.query) {
        const raw: Record<string, string | string[]> = {};
        for (const [k, val] of url.searchParams) {
          const prev = raw[k];
          raw[k] = prev === undefined ? val : Array.isArray(prev) ? [...prev, val] : [prev, val];
        }
        const r = route.query(raw);
        if ('error' in r) return json(400, error(400, 'FST_ERR_VALIDATION', r.error.message), h, head);
        query = r.value as Record<string, unknown>;
      }
      let params: Record<string, unknown> = {};
      if (route.params) {
        const raw: Record<string, string> = {};
        for (const [k, val] of Object.entries(m?.raw ?? {})) {
          try {
            raw[k] = decodeURIComponent(val);
          } catch {
            // Fastify's own onBadUrl reply, so both stacks answer alike.
            const body = { error: 'Bad Request', code: 'FST_ERR_BAD_URL', message: `'${url.pathname}' is not a valid url component`, statusCode: 400 };
            return json(400, JSON.stringify(body), h, head);
          }
        }
        const r = route.params(raw);
        if ('error' in r) return json(400, error(400, 'FST_ERR_VALIDATION', r.error.message), h, head);
        params = r.value as Record<string, unknown>;
      }
      const out = await route.run(query, params);
      if (route.cache) h.set('cache-control', route.cache);
      const body = route.serialize ? route.serialize(out.body) : JSON.stringify(out.body);
      return json(out.status ?? 200, body, h, head);
    } catch (err) {
      if (err instanceof PublicError) {
        if (err.statusCode >= 500) o.log.warn({ code: err.code }, err.message);
        return json(err.statusCode, error(err.statusCode, err.code, err.message), h, head);
      }
      // The route key, not the path: a nullifier hash must not reach the logs.
      o.log.error({ err, path: m?.key ?? url.pathname }, 'unhandled error');
      return json(500, error(500, 'INTERNAL', 'Internal Server Error'), h, head);
    }
  };
}
