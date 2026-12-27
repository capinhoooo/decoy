// WebCrypto only, so the same code signs on Bun and on Cloudflare Workers.

const PEM = /^-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/;
const ALG = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

/** Why a string is not a usable PKCS#8 PEM, or null. Never echoes the key. */
export function pkcs8Problem(pem: string): string | null {
  if (pem.includes('BEGIN RSA PRIVATE KEY')) {
    return 'is PKCS#1; convert it with `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app.pk8.pem`';
  }
  if (!PEM.test(pem.trim())) return 'must be a PKCS#8 PEM (-----BEGIN PRIVATE KEY-----)';
  return null;
}

function pemToDer(pem: string): ArrayBuffer {
  const m = PEM.exec(pem.trim());
  if (!m?.[1]) throw new Error('not a PKCS#8 PEM');
  const bin = atob(m[1].replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

/** Non-extractable signing key from the App's PKCS#8 private key. */
export function importAppKey(pem: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('pkcs8', pemToDer(pem), ALG, false, ['sign']);
}

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const b64urlJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

/** GitHub's JWT limits: exp at most 10 min ahead; iat backdated 60 s for clock drift. */
export const JWT_BACKDATE_SEC = 60;
export const JWT_TTL_SEC = 540;

/**
 * RS256 App JWT. `iss` is the client ID (string) or the numeric App ID; GitHub
 * documents both, so a numeric id is sent as a JSON number like its examples.
 */
export async function appJwt(key: CryptoKey, iss: string, nowSec: number): Promise<string> {
  const header = b64urlJson({ alg: 'RS256', typ: 'JWT' });
  const payload = b64urlJson({
    iat: nowSec - JWT_BACKDATE_SEC,
    exp: nowSec + JWT_TTL_SEC,
    iss: /^[0-9]+$/.test(iss) ? Number(iss) : iss,
  });
  const input = `${header}.${payload}`;
  const sig = await crypto.subtle.sign(ALG, key, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}
