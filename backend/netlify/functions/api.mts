// The whole API as one Netlify Function: each Web Request is replayed into Fastify with inject().
import { buildRuntimeApp } from '../../src/app.ts';
import { runtime } from '../../src/netlify.ts';

const rt = runtime();
const ready = buildRuntimeApp(rt).then(async (app) => (await app.ready(), app));
// Hop-by-hop headers belong to the platform's connection, not to the replayed response.
const DROP = new Set(['connection', 'transfer-encoding', 'keep-alive']);

export default async (req: Request, context: { ip?: string }): Promise<Response> => {
  const app = await ready;
  const url = new URL(req.url);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const res = await app.inject({
    method: req.method as 'GET',
    url: url.pathname + url.search,
    headers: Object.fromEntries(req.headers),
    payload: hasBody ? Buffer.from(await req.arrayBuffer()) : undefined,
    // Netlify's edge sets context.ip; Fastify sees it as the socket address.
    remoteAddress: context.ip ?? '127.0.0.1',
  });
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined || DROP.has(k)) continue;
    if (Array.isArray(v)) v.forEach((x) => headers.append(k, String(x)));
    else headers.set(k, String(v));
  }
  const noBody = req.method === 'HEAD' || res.statusCode === 204 || res.statusCode === 304;
  return new Response(noBody ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers });
};

export const config = { path: '/*' };
