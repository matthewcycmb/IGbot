import { z } from 'zod';
import { MetaClient, MetaError } from './meta-client';

const callback = 'https://hugo-instagram.vercel.app/api/meta/login';
const tokenResponse = z.object({
  access_token: z.string().regex(/^[\x21-\x7e]+$/),
  token_type: z
    .string()
    .regex(/^bearer$/i)
    .optional(),
  error: z.never().optional(),
});

// The callback validates the operator session and one-use state first. Never
// send this grant to the browser or replace the worker's token during validation.
export async function exchangeMetaCode(code: string, redirectUri: string): Promise<{ accessToken: string }> {
  const { META_IG_APP_ID: appId, META_APP_SECRET: secret, META_IG_ACCOUNT_ID: account } = process.env;
  if (
    process.env.META_LOGIN !== 'unified' ||
    (process.env.META_GRAPH_VERSION || 'v27.0') !== 'v27.0' ||
    !appId ||
    !/^[1-9]\d{0,31}$/.test(appId) ||
    !account ||
    !/^[1-9]\d{0,31}$/.test(account) ||
    !secret ||
    !/^[\x21-\x7e]{32,}$/.test(secret) ||
    secret === process.env.META_VERIFY_TOKEN ||
    redirectUri !== callback
  )
    throw new MetaError('configuration');
  if (typeof code !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(code)) throw new MetaError('invalid');

  // Keep the code and app secret out of request URLs and fetch traces.
  try {
    const response = await fetch('https://graph.facebook.com/v27.0/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: appId,
        client_secret: secret,
        redirect_uri: redirectUri,
        code,
        grant_type: 'authorization_code',
      }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok || response.redirected) throw new MetaError('auth');
    const accessToken = tokenResponse.safeParse(await response.json()).data?.access_token;
    if (!accessToken || accessToken === secret || accessToken === process.env.META_VERIFY_TOKEN)
      throw new MetaError('auth');
    const identity = await new MetaClient(undefined, accessToken).identity();
    if (identity.id !== account || identity.username.toLowerCase() !== 'hugothedog.co')
      throw new MetaError('auth');
    return { accessToken };
  } catch (error) {
    // Provider payloads, exceptions and parse errors can contain credentials.
    throw new MetaError(error instanceof MetaError ? error.kind : 'unavailable');
  }
}
