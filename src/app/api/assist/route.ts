import { after } from 'next/server';
import { z } from 'zod';
import { origin } from '../../../server/config';
import { redeemHandoff, releaseHandoff } from '../../../server/web-agent-live';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 180;

const command = z.strictObject({
  action: z.enum(['start', 'release']),
  token: z.string().regex(/^[\w-]{43}$/),
});
const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

async function read(req: Request) {
  if (!req.body || Number(req.headers.get('content-length')) > 160) return;
  const reader = req.body.getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (text.length + value.length > 160) {
      await reader.cancel();
      return;
    }
    text += Buffer.from(value).toString('latin1');
  }
  return command.parse(JSON.parse(text));
}

export async function POST(req: Request) {
  const unavailable = () => Response.json({ expired: true }, { status: 410, headers });
  try {
    const site = req.headers.get('sec-fetch-site');
    if (
      req.headers.get('origin') !== origin() ||
      !origin().startsWith('https://') ||
      (site && site !== 'same-origin') ||
      new URL(req.url).search ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      return unavailable();
    const data = await read(req);
    if (!data) return unavailable();
    if (data.action === 'release') {
      await releaseHandoff(data.token);
      return new Response(null, { status: 204, headers });
    }
    const result = await redeemHandoff(data.token, after);
    return result ? Response.json(result, { headers }) : unavailable();
  } catch {
    return unavailable();
  }
}
