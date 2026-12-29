import { verifyPickup, recordPickup } from '../../../../server/hosted-pickup';
import { limitedBody } from '../../../../server/practice-payment';

export const runtime = 'nodejs';
export async function POST(req: Request, ctx: { params: Promise<{ merchant: string }> }) {
  const { merchant } = await ctx.params;
  const raw = await limitedBody(req, 256 * 1024).catch(() => null);
  if (!raw) return new Response(null, { status: 400 });
  const event = verifyPickup(merchant, raw, req.headers);
  if (event === undefined) return new Response(null, { status: 400 });
  if (event) {
    try {
      await recordPickup(event);
    } catch {
      return new Response(null, { status: 503 });
    }
  }
  return new Response(null, { status: 204 });
}
