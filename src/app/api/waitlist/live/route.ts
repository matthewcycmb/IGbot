import { after } from 'next/server';
import { z } from 'zod';
import { origin } from '../../../../server/config';
import { limitedBody } from '../../../../server/practice-payment';
import { startWaitlist } from '../../../../server/waitlist-live';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 180;

const key = z.string().regex(/^[\w-]{43}$/);
const request = z.union([
  z.strictObject({ key }),
  z.strictObject({ key, digits: z.string().regex(/^\d{4}$/), remember: z.boolean() }),
]);
const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};
export async function POST(req: Request) {
  const unavailable = () => new Response(null, { status: 410, headers });
  try {
    if (
      req.headers.get('origin') !== origin() ||
      !origin().startsWith('https://') ||
      new URL(req.url).origin !== origin() ||
      new URL(req.url).search ||
      (req.headers.has('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin') ||
      req.headers.get('content-type') !== 'application/json'
    )
      return unavailable();
    const input = request.parse(JSON.parse(await limitedBody(req, 144)));
    const reply = await startWaitlist(input, req.headers.get('cookie') ?? '', after);
    if (!reply) return unavailable();
    return Response.json(reply.body, {
      headers: { ...headers, ...(reply.cookie && { 'Set-Cookie': reply.cookie }) },
    });
  } catch {
    // Never log request bodies, cookies, guest details or debugger URLs.
    return unavailable();
  }
}
