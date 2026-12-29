import { mac, open, scope } from '../../../../server/config';
import { db } from '../../../../server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// Meta may fetch a file more than once. Only the temporary random capability
// can retrieve this one pre-rendered PNG. No URL or customer fields to render.
export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const missing = () => new Response(null, { status: 404, headers });
  const { file } = await params;
  if (scope() !== 'bot' || !/^[\w-]{43}\.png$/.test(file)) return missing();
  try {
    const {
      rows: [row],
    } = await db().query<{ id: string; image: Buffer }>(
      `SELECT r.id,r.image FROM bot_booking_receipts r JOIN threads t ON r.chat_id=t.id
       WHERE r.image_key=$1 AND r.image_until>clock_timestamp() AND r.photo IN ('sending','sent')
         AND t.selected AND t.bot_approved AND NOT t.is_group AND NOT t.muted AND NOT t.stopped`,
      [mac('receipt-view', file.slice(0, -4))],
    );
    if (!row) return missing();
    const bytes = Buffer.from(open<string>('photo:' + row.id, row.image), 'base64');
    return new Response(new Uint8Array(bytes), {
      headers: { ...headers, 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) },
    });
  } catch {
    return missing();
  }
}
