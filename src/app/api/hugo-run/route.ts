import { inCloud } from '../../../server/cloud-control';
import { cloudTick } from '../../../server/cloud';
import { equal } from '../../../server/config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 180;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (
    !inCloud() ||
    !secret ||
    secret.length < 32 ||
    !equal(req.headers.get('authorization') ?? '', 'Bearer ' + secret)
  )
    return new Response(null, { status: 401 });
  try {
    return new Response(null, {
      status: (await cloudTick()) ? 200 : 503,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    console.error('Hugo scheduled check failed');
    return new Response(null, { status: 503 });
  }
}
