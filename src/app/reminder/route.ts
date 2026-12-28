import { directMessages, origin, token } from '../../server/config';
import { reminderCalendar } from '../../server/reminder-calendar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

function unavailable() {
  return new Response(
    'This link is unavailable. For an upcoming reminder, reply to Hugo’s confirmation with “add to calendar” to get a fresh link.',
    { status: 404, headers },
  );
}

// The link's fragment never reaches access logs or link previews. Use a
// native form so a user tap opens the calendar file without third-party JS.
export function GET() {
  if (!directMessages()) return unavailable();
  const nonce = token();
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hugo · Calendar reminder</title>
<style nonce="${nonce}">
body{margin:0;background:#f7f8fc;color:#111832;font:17px/1.5 system-ui,sans-serif}
main{max-width:24rem;margin:10vh auto;padding:1.6rem}
h1{font-size:2.1rem;line-height:1.12;letter-spacing:-.04em;margin:.5rem 0}
strong{color:#2659d9}
button{width:100%;border:0;border-radius:1rem;padding:1rem;background:#2659d9;color:#fff;font:inherit;font-weight:650;cursor:pointer}
button:disabled{opacity:.5}
small{display:block;color:#454d67;margin-top:1rem}
</style></head>
<body><main><strong>Hugo</strong><h1>Get a calendar alert</h1>
<p>Open the file and save it to a private calendar. Set the alert for the event time and allow calendar notifications.</p>
<form method="post" action="/reminder" autocomplete="off"><input type="hidden" name="key">
<button disabled>Add to Calendar</button></form>
<small id="help">If Instagram can’t open the file, open the original link in Safari.</small>
<small>Keep this link private. If you cancel in Hugo, delete the saved event from your calendar too.</small>
</main>
<script nonce="${nonce}">
const key=location.hash.slice(1);
if (/^[A-Za-z0-9_-]{40,700}$/.test(key)) {
  document.querySelector('input').value=key;
  document.querySelector('button').disabled=false;
} else {
  document.getElementById('help').textContent='Open your private link from Hugo. To get a new one, reply “add to calendar” to your reminder confirmation.';
}
</script></body></html>`,
    {
      headers: {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'`,
      },
    },
  );
}

export async function POST(req: Request) {
  if (
    !directMessages() ||
    !req.body ||
    req.headers.get('origin') !== origin() ||
    req.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded'
  )
    return unavailable();
  const reader = req.body.getReader();
  let form = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (form.length + value.byteLength > 704) {
      await reader.cancel();
      return unavailable();
    }
    form += Buffer.from(value).toString('latin1');
  }
  if (!form.startsWith('key=')) return unavailable();
  const file = await reminderCalendar(form.slice(4));
  if (!file) return unavailable();
  return new Response(file, {
    headers: {
      ...headers,
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="hugo-reminder.ics"',
    },
  });
}
