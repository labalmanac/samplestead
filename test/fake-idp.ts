import crypto from 'node:crypto';
import type { HttpFetch } from '../src/server/oidc.js';

/**
 * A stand-in for an OpenID Connect provider: it publishes its configuration and its signing key,
 * and trades a code for an ID token it signs. Tests bend single answers to see them refused.
 */
export interface FakeIdp {
  issuer: string;
  fetch: HttpFetch;
  /** the claims of the person "signing in" next; merged over sensible defaults */
  person: Record<string, unknown>;
  /** change the token before it is signed, or the signed token before it is sent */
  tamper: { claims?: (c: Record<string, unknown>) => Record<string, unknown>; header?: Record<string, unknown>; token?: (t: string) => string; signWith?: crypto.KeyObject; hmacWithPublicKey?: boolean };
  /** what the token endpoint was last sent */
  lastTokenRequest: { headers: Record<string, string>; form: URLSearchParams } | null;
  calls: string[];
  down: boolean;
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

export function fakeIdp(clientId: string, issuer = 'https://login.example.org/realms/lab'): FakeIdp {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
  const nonces = new Map<string, string>();
  const idp: FakeIdp = {
    issuer, person: { sub: 'sub-1', preferred_username: 'ada', name: 'Ada Admin', email: 'ada@example.org', email_verified: true }, tamper: {}, lastTokenRequest: null, calls: [], down: false,
    fetch: async (url, init) => {
      idp.calls.push(url);
      if (idp.down) throw new Error('connect ECONNREFUSED');
      const json = (status: number, body: unknown) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
      if (url === `${issuer}/.well-known/openid-configuration`) return json(200, { issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/certs`, token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'] });
      if (url === `${issuer}/certs`) return json(200, { keys: [jwk] });
      if (url === `${issuer}/token`) {
        const form = new URLSearchParams(init?.body ?? '');
        idp.lastTokenRequest = { headers: init?.headers ?? {}, form };
        const code = form.get('code') ?? '';
        if (!nonces.has(code)) return json(400, { error: 'invalid_grant' });
        const now = Math.floor(Date.now() / 1000);
        let claims: Record<string, unknown> = { iss: issuer, aud: clientId, exp: now + 300, iat: now, nonce: nonces.get(code), ...idp.person };
        nonces.delete(code);
        if (idp.tamper.claims) claims = idp.tamper.claims(claims);
        const header = { alg: 'RS256', kid: 'k1', typ: 'JWT', ...(idp.tamper.header ?? {}) };
        const data = `${b64(header)}.${b64(claims)}`;
        const sig = header.alg === 'none' ? '' : idp.tamper.hmacWithPublicKey
          ? crypto.createHmac('sha256', publicKey.export({ type: 'spki', format: 'pem' })).update(data).digest('base64url')
          : crypto.sign('sha256', Buffer.from(data), idp.tamper.signWith ?? privateKey).toString('base64url');
        const token = `${data}.${sig}`;
        return json(200, { access_token: 'at', token_type: 'Bearer', id_token: idp.tamper.token ? idp.tamper.token(token) : token });
      }
      return json(404, { error: 'not_found' });
    },
  };
  /** what the provider does when the browser arrives: remember the nonce and hand out a code */
  (idp as FakeIdp & { authorize: (url: string) => { code: string; state: string } }).authorize = (url: string) => {
    const q = new URL(url).searchParams;
    const code = crypto.randomBytes(8).toString('hex');
    nonces.set(code, q.get('nonce') ?? '');
    return { code, state: q.get('state') ?? '' };
  };
  return idp;
}
export const authorize = (idp: FakeIdp, url: string): { code: string; state: string } => (idp as FakeIdp & { authorize: (url: string) => { code: string; state: string } }).authorize(url);
