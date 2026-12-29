import { equal, mac, origin } from './config';
import { paymentSetup } from './browser-payment';

const path = '/practice-pay/';
export function practicePaymentURL(count: number) {
  const intent = Math.floor(Date.now() / 1000 + 600) + '_' + count;
  return origin() + path + intent + '_' + mac('practice-payment', intent);
}
export function practicePayment(id: string) {
  if (paymentSetup()?.mode !== 'sandbox') return;
  const m = /^(\d{10})_([1-4])_([\w-]{43})$/.exec(id);
  if (!m || !equal(m[3], mac('practice-payment', m[1] + '_' + m[2]))) return;
  const expires = Number(m[1]) * 1000;
  if (expires <= Date.now() || expires > Date.now() + 601000) return;
  return {
    order_id: id,
    amount_cents: String(600 * Number(m[2])),
    currency: 'CAD',
    description: m[2] + ' veggie taco' + (m[2] === '1' ? '' : 's'),
    expires_at: new Date(expires).toISOString(),
    mode: 'sandbox',
  };
}

// Reject chunked oversize bodies too. Never include the payload in an error.
export async function limitedBody(req: Request, limit: number) {
  if (!req.body || Number(req.headers.get('content-length')) > limit) throw Error();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString('utf8');
    if ((limit -= value.length) < 0) {
      await reader.cancel();
      throw Error();
    }
    chunks.push(value);
  }
}
