import { after } from 'next/server';
import { inCloud } from '../../../server/cloud-control';
import { cloudTick, recoverWorkers, workerDeployment } from '../../../server/cloud';
import { equal } from '../../../server/config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 180;

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  return (
    inCloud() &&
    secret &&
    secret.length >= 32 &&
    equal(req.headers.get('authorization') ?? '', 'Bearer ' + secret)
  );
}

// Reject stale deployments after a promotion and keep the wake-only path
// separate from the scheduled maintenance and fanout leader.
export async function POST(req: Request) {
  const deployment = workerDeployment();
  if (!authorized(req) || !deployment || req.headers.get('x-hugo-deployment') !== deployment)
    return new Response(null, { status: 401 });
  const deadline = Date.now() + 100000;
  after(() => recoverWorkers(deadline).catch(() => console.warn('Hugo worker interrupted, queue retained')));
  return new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store' } });
}

export async function GET(req: Request) {
  if (!authorized(req)) return new Response(null, { status: 401 });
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
