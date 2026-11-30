import { createHash, randomBytes } from 'node:crypto';
import { InputError } from './media.mjs';

const randomToken = () => randomBytes(32).toString('base64url');
function cookieValue(req, name) {
  return (req.headers.cookie || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
}

export function createAuth(origin, clientId, secret, request = fetch) {
  const secure = origin.protocol === 'https:';
  const enabled = Boolean(clientId && secret && (secure || ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)));
  const prefix = secure ? '__Host-cutroom-' : 'cutroom-';
  const callback = new URL('/auth/google/callback', origin).href;
  const pending = new Map(), sessions = new Map();
  const cookie = (name, value, seconds) => prefix + name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds + (secure ? '; Secure' : '');
  const sweep = setInterval(() => {
    for (const entries of [pending, sessions]) {
      for (const [key, entry] of entries) if (Date.now() >= entry.until) entries.delete(key);
    }
  }, 60000);
  sweep.unref();
  function redirect(res, location) {
    res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    res.end();
  }
  function account(req) {
    const session = sessions.get(cookieValue(req, prefix + 'session'));
    return session && session.until > Date.now() ? session.user : null;
  }
  function start(req, res) {
    if (!enabled) throw new InputError('Google sign-in needs a web client ID, client secret and HTTPS public origin (localhost works for development).', 503);
    // Caddy may forward the public host separately from the upstream Host.
    // All redirect destinations still come from the configured origin.
    const forwardedHost = req.headers['x-forwarded-host'];
    if (req.headers.host?.toLowerCase() !== origin.host &&
        !(typeof forwardedHost === 'string' && forwardedHost.toLowerCase() === origin.host))
      return redirect(res, new URL('/auth/google', origin).href);
    pending.delete(cookieValue(req, prefix + 'login'));
    const browser = randomToken(), state = randomToken(), verifier = randomToken();
    pending.set(browser, { state, verifier, until: Date.now() + 600000 });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid email',
      state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    res.setHeader('Set-Cookie', cookie('login', browser, 600));
    redirect(res, url.href);
  }
  async function finish(req, res, params) {
    const browser = cookieValue(req, prefix + 'login'), txn = pending.get(browser);
    if (!enabled || !txn || txn.until <= Date.now() || txn.state !== params.get('state'))
      throw new InputError('This sign-in link expired or belongs to another browser. Open Cutroom and sign in again.');
    pending.delete(browser);
    res.setHeader('Set-Cookie', cookie('login', '', 0));
    if (!params.get('code') || params.has('error')) return redirect(res, '/');
    let profile;
    try {
      const response = await request('https://oauth2.googleapis.com/token', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({ code: params.get('code'), grant_type: 'authorization_code', redirect_uri: callback,
          client_id: clientId, client_secret: secret, code_verifier: txn.verifier })
      });
      if (!response.ok) throw new Error();
      const token = (await response.json()).access_token;
      if (typeof token !== 'string' || !token) throw new Error();
      // Identity comes directly from Google's authenticated UserInfo endpoint.
      const info = await request('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15000)
      });
      if (!info.ok) throw new Error();
      profile = await info.json();
    } catch {
      throw new InputError('Google sign-in could not finish. Check the web client credentials and try signing in again.', 502);
    }
    if (typeof profile?.sub !== 'string' || !profile.sub || profile.email_verified !== true || typeof profile.email !== 'string')
      throw new InputError('Choose a Google account with a verified email address.', 403);
    const key = randomToken(), ttl = 86400;
    sessions.delete(cookieValue(req, prefix + 'session'));
    sessions.set(key, { user: { id: profile.sub, email: profile.email }, until: Date.now() + ttl * 1000 });
    res.setHeader('Set-Cookie', [cookie('login', '', 0), cookie('session', key, ttl)]);
    redirect(res, '/');
  }
  function logout(req, res) {
    sessions.delete(cookieValue(req, prefix + 'session'));
    res.setHeader('Set-Cookie', cookie('session', '', 0));
    res.writeHead(204); res.end();
  }
  return { enabled, account, start, finish, logout };
}
