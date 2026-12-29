import { z } from 'zod';
import { limitedBody, practicePayment } from '../../../server/practice-payment';
import { mac } from '../../../server/config';
import { controlDb } from '../../../server/db';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };
const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy':
    "default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
};
const reject = () => new Response(null, { status: 404, headers });
export async function GET(req: Request, { params }: Context) {
  const { id } = await params;
  const quote = practicePayment(id);
  if (!quote || new URL(req.url).search) return reject();
  const fields = Object.entries(quote)
    .map(([k, v]) => '<input type="hidden" name="' + k + '" value="' + v + '">')
    .join('');
  return new Response(
    '<!doctype html><title>Hugo practice merchant</title><h1>Sandbox only</h1><p>No food or charges. Open the private test link from Hugo.</p><main hidden><form method="post" action="/practice-pay/' +
      id +
      '">' +
      fields +
      '<input name="pan" autocomplete="cc-number"><input name="code" autocomplete="cc-csc"><input name="month" autocomplete="cc-exp-month"><input name="year" autocomplete="cc-exp-year"><button type="submit">Simulate</button></form></main>',
    { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
  );
}
// No processor, external notifications, orders or payment storage. Return a
// receipt only if the proxy replaced BOTH tokens with the public test values.
export async function POST(req: Request, { params }: Context) {
  try {
    const { id } = await params;
    const quote = practicePayment(id);
    const key = req.headers.get('idempotency-key');
    if (
      !quote ||
      new URL(req.url).search ||
      !key ||
      !z.uuid().safeParse(key).success ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded'
    )
      return reject();
    const fields = new URLSearchParams(await limitedBody(req, 1024));
    const expected = { ...quote, pan: '4242424242424242', code: '123', month: '12', year: '2030' };
    if (
      fields.size !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => fields.get(k) !== v)
    )
      return reject();
    const attempt = await controlDb().query(
      "SELECT 1 FROM bot_booking_attempts WHERE action_id=$1 AND source_key=$2 AND phase='request'",
      [key, 'payment:' + mac('payment-order', '/practice-pay/' + id)],
    );
    if (!attempt.rowCount) return reject();
    const reference = 'HX-' + mac('practice-receipt', id).slice(0, 12);
    return Response.json(
      {
        status: 'paid',
        order_id: id,
        amount_cents: Number(quote.amount_cents),
        currency: quote.currency,
        mode: 'sandbox',
        reference,
      },
      { headers },
    );
  } catch {
    return reject();
  }
}
