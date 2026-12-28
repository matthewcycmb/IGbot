import { botHandle, directMessages, mac, origin, seal, token } from '../../../../server/config';
import { db } from '../../../../server/db';
import { exchangeMetaCode } from '../../../../server/meta-exchange';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

const base = 'https://hugo-instagram.vercel.app';
const callback = base + '/api/meta/login';
const cookie = '__Host-hugo-meta-pair';
const nonce = /^[A-Za-z0-9_-]{43}$/;
const protection = '; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=';
function reply(status: number, text: string, location?: string, browser?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  if (location) headers.set('Location', location);
  if (browser !== undefined)
    headers.set('Set-Cookie', cookie + '=' + browser + protection + (browser ? '600' : '0'));
  return new Response(text, { status, headers });
}
const reject = () => reply(403, 'This connection link is invalid or expired.');
// Only the operator with database access can mint a short-lived start key.
// An approved grant is staged for the operator. No browser can read the
// credential, enable the DM route, or change the account used for delivery.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const { META_IG_APP_ID: app, META_CONFIG_ID: config, META_IG_ACCOUNT_ID: account } = process.env;
  if (
    !directMessages() ||
    botHandle() !== 'hugothedog.co' ||
    origin() !== base ||
    url.origin !== base ||
    url.pathname !== '/api/meta/login' ||
    process.env.META_LOGIN !== 'unified' ||
    process.env.META_DM_MODE !== 'verify' ||
    !app ||
    !config ||
    !account ||
    ![app, config, account].every((s) => /^[1-9]\d{0,31}$/.test(s)) ||
    (process.env.META_APP_SECRET?.length ?? 0) < 32 ||
    (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production')
  )
    return reject();
  const p = url.searchParams;
  if (p.size === 1 && p.get('result') === 'received')
    return reply(200, 'Return to Hugo setup to check the connection status.');
  try {
    const start = p.get('start');
    if (start && nonce.test(start) && p.size === 1) {
      const state = token(),
        browser = token();
      const result = await db().query(
        `UPDATE bot_meta_grants SET state_key=$2,browser_key=$3
        WHERE start_key=$1 AND state_key IS NULL AND consumed_at IS NULL AND expires_at>clock_timestamp()`,
        [mac('meta-start', start), mac('meta-state', state), mac('meta-browser', browser)],
      );
      if (result.rowCount !== 1) return reject();
      const auth = new URL('https://www.facebook.com/dialog/oauth');
      auth.search = new URLSearchParams({
        client_id: app,
        config_id: config,
        redirect_uri: callback,
        response_type: 'code',
        prompt: 'login',
        state,
      }).toString();
      return reply(302, '', auth.href, browser);
    }
    const state = p.get('state');
    const values = (request.headers.get('cookie') ?? '')
      .split(';')
      .map((v) => v.trim())
      .filter((v) => v.startsWith(cookie + '='));
    const browser = values[0]?.slice(cookie.length + 1);
    if (
      start !== null ||
      !state ||
      !nonce.test(state) ||
      p.getAll('state').length !== 1 ||
      !browser ||
      values.length !== 1 ||
      !nonce.test(browser) ||
      p.getAll('code').length > 1
    )
      return reject();
    // Consume before the outbound call, even for a denial or a timeout.
    const claim = await db().query<{ start_key: string }>(
      `UPDATE bot_meta_grants SET consumed_at=clock_timestamp(),browser_key=NULL
      WHERE state_key=$1 AND browser_key=$2 AND consumed_at IS NULL AND expires_at>clock_timestamp() RETURNING start_key`,
      [mac('meta-state', state), mac('meta-browser', browser)],
    );
    if (claim.rowCount !== 1) return reject();
    const code = p.get('code');
    if (!code || p.has('error') || p.has('error_reason') || code.length > 4096) return reject();
    const { accessToken } = await exchangeMetaCode(code, callback);
    const key = claim.rows[0].start_key;
    const saved = await db().query(
      `UPDATE bot_meta_grants SET credential=$2
      WHERE start_key=$1 AND consumed_at IS NOT NULL AND credential IS NULL AND expires_at>clock_timestamp()`,
      [key, seal('meta-grant:' + key, accessToken)],
    );
    if (saved.rowCount !== 1) return reject();
    return reply(303, '', callback + '?result=received', '');
  } catch {
    return reply(502, 'Hugo could not verify the connection. Start a new login from setup.');
  }
}
