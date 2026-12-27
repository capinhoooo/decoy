import { appJwt, importAppKey } from './jwt.ts';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_API_VERSION = '2026-03-10';
const USER_AGENT = 'decoy-backend';
const TIMEOUT_MS = 10_000;
// GitHub best practice: serial requests, at least 1 s between mutative ones.
const MIN_POST_GAP_MS = 1_000;
// Installation tokens live 1 h; renew well before so a slow run never sends an expired one.
const TOKEN_MARGIN_MS = 5 * 60_000;
const MAX_ERROR_CHARS = 300;

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface GithubAppConfig {
  /** Client ID (recommended by GitHub) or numeric App ID. */
  appId: string;
  /** PKCS#8 PEM. */
  privateKey: string;
  owner: string;
  repo: string;
}

export interface ReportInput {
  summary: string;
  description: string;
  severity: Severity;
}

export interface FiledReport {
  ghsaId: string;
  htmlUrl: string | null;
}

/**
 * `ambiguous` means GitHub may have created the report even though we saw an
 * error (timeout, dropped connection, 5xx on the create call). Retrying such a
 * failure could file twice, so callers must not retry it automatically.
 */
export class GithubError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly ambiguous: boolean,
    readonly retryAfterSec: number | null = null,
    readonly requestId: string | null = null,
  ) {
    super(message);
    this.name = 'GithubError';
  }
}

// GitHub's message is echoed into logs and the database, so keep it short and single line.
const clean = (s: string) =>
  Array.from(s.slice(0, MAX_ERROR_CHARS), (ch) => (ch < ' ' || ch === '\u007f' ? ' ' : ch)).join('');

function retryAfter(res: Response, nowMs: number): number | null {
  const ra = res.headers.get('retry-after');
  if (ra && /^[0-9]+$/.test(ra)) return Number(ra);
  if (res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (Number.isFinite(reset) && reset > 0) return Math.max(0, Math.ceil(reset - nowMs / 1000));
  }
  return null;
}

interface Call {
  method: 'GET' | 'POST';
  path: string;
  auth: string;
  body?: unknown;
  /** Whether an unseen outcome may still have taken effect on GitHub. */
  mayHaveApplied?: boolean;
}

/** Files private vulnerability reports as a GitHub App installation. One instance per process. */
export class GithubClient {
  private key: Promise<CryptoKey> | null = null;
  private installationId: number | null = null;
  private token: { value: string; expiresAt: number } | null = null;
  private lastPostAt = 0;

  constructor(
    private readonly cfg: GithubAppConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private repoPath(): string {
    return `/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repo)}`;
  }

  private async call<T>(c: Call): Promise<T> {
    if (c.method === 'POST') {
      const wait = this.lastPostAt + MIN_POST_GAP_MS - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastPostAt = this.now();
    }
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${c.auth}`,
      'user-agent': USER_AGENT,
      'x-github-api-version': GITHUB_API_VERSION,
    };
    if (c.body !== undefined) headers['content-type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetchImpl(`${GITHUB_API}${c.path}`, {
        method: c.method,
        headers,
        body: c.body === undefined ? undefined : JSON.stringify(c.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // A redirect means the repo moved; fail loudly instead of sending the token on.
        redirect: 'manual',
      });
    } catch (err) {
      throw new GithubError(`${c.method} ${c.path} failed: ${(err as Error).name}`, null, c.mayHaveApplied === true);
    }
    const requestId = res.headers.get('x-github-request-id');
    if (res.status >= 300 && res.status < 400) {
      throw new GithubError(
        `${c.method} ${c.path} redirected (${res.status}); update GITHUB_REPORT_REPO`,
        res.status,
        false,
        null,
        requestId,
      );
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      let msg: string;
      try {
        const j = JSON.parse(text) as { message?: unknown; errors?: unknown };
        msg = [typeof j.message === 'string' ? j.message : '', j.errors ? JSON.stringify(j.errors) : '']
          .filter(Boolean)
          .join(' ');
      } catch {
        msg = '';
      }
      throw new GithubError(
        clean(`${c.method} ${c.path} returned ${res.status}${msg ? `: ${msg}` : ''}`),
        res.status,
        c.mayHaveApplied === true && res.status >= 500,
        retryAfter(res, this.now()),
        requestId,
      );
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GithubError(`${c.method} ${c.path} returned non-JSON`, res.status, c.mayHaveApplied === true);
    }
  }

  private async jwt(): Promise<string> {
    this.key ??= importAppKey(this.cfg.privateKey);
    try {
      return await appJwt(await this.key, this.cfg.appId, Math.floor(this.now() / 1000));
    } catch (err) {
      this.key = null;
      throw new GithubError(`App private key unusable: ${(err as Error).name}`, null, false);
    }
  }

  /** Installation token limited to the one configured repository. */
  private async installationToken(): Promise<string> {
    if (this.token && this.token.expiresAt - TOKEN_MARGIN_MS > this.now()) return this.token.value;
    const jwt = await this.jwt();
    if (this.installationId === null) {
      const inst = await this.call<{ id?: unknown }>({ method: 'GET', path: `${this.repoPath()}/installation`, auth: jwt });
      if (typeof inst.id !== 'number') throw new GithubError('installation response has no id', null, false);
      this.installationId = inst.id;
    }
    let t: { token?: unknown; expires_at?: unknown };
    try {
      // The App itself holds only advisories write + metadata read, so repo narrowing is
      // the meaningful limit; the documented permissions schema has no advisories key.
      t = await this.call({
        method: 'POST',
        path: `/app/installations/${this.installationId}/access_tokens`,
        auth: jwt,
        body: { repositories: [this.cfg.repo] },
      });
    } catch (err) {
      // Uninstalled or reinstalled: look the installation up again next time.
      if (err instanceof GithubError && (err.status === 404 || err.status === 401)) this.installationId = null;
      throw err;
    }
    const expiresAt = typeof t.expires_at === 'string' ? Date.parse(t.expires_at) : NaN;
    if (typeof t.token !== 'string' || !Number.isFinite(expiresAt)) {
      throw new GithubError('access token response is malformed', null, false);
    }
    this.token = { value: t.token, expiresAt };
    return t.token;
  }

  /** POST /repos/{owner}/{repo}/security-advisories/reports (private vulnerability reporting). */
  async createReport(r: ReportInput): Promise<FiledReport> {
    const token = await this.installationToken();
    let res: { ghsa_id?: unknown; html_url?: unknown };
    try {
      res = await this.call({
        method: 'POST',
        path: `${this.repoPath()}/security-advisories/reports`,
        auth: token,
        body: { summary: r.summary, description: r.description, severity: r.severity },
        mayHaveApplied: true,
      });
    } catch (err) {
      if (err instanceof GithubError && err.status === 401) this.token = null;
      throw err;
    }
    if (typeof res.ghsa_id !== 'string' || !/^GHSA(-[0-9a-z]{4}){3}$/.test(res.ghsa_id)) {
      // Created (2xx) but unreadable: treat as filed-but-unknown so it is never sent again.
      throw new GithubError('report created but the response has no valid ghsa_id', null, true);
    }
    const htmlUrl =
      typeof res.html_url === 'string' && res.html_url.startsWith('https://github.com/') ? res.html_url : null;
    return { ghsaId: res.ghsa_id, htmlUrl };
  }
}
