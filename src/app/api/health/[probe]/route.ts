import { hugoReady } from '../../../../server/hugo-monitor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Liveness must remain responsive even when a dependency is down.
// Deliberately omit the reason for any failure on these unauthenticated routes.
export async function GET(_request: Request, context: { params: Promise<{ probe: string }> }) {
  const { probe } = await context.params;
  const status =
    probe === 'live'
      ? 200
      : probe === 'ready' || probe === 'dm-ready'
        ? (await hugoReady(probe === 'dm-ready'))
          ? 200
          : 503
        : 404;
  return new Response(null, {
    status,
    headers: { 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex' },
  });
}
