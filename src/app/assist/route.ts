import { token } from '../../server/config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// This page is inert on GET. Keep credentials out of first-party URLs,
// history, referrers, tracking scripts, link previews and browser storage.
export function GET() {
  const nonce = token();
  return new Response(
    `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>Hugo · Private browser</title>
<style nonce="${nonce}">
*{box-sizing:border-box}
body{margin:0;background:#f5f7fd;color:#131c36;font:16px/1.5 system-ui,sans-serif;display:flex;flex-direction:column;height:100vh;height:100dvh;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
main{margin:auto;width:min(100%,26rem);padding:1.6rem}
strong{color:#1951d2;font-weight:790;letter-spacing:-.03em}
h1{font-size:2.4rem;letter-spacing:-.05em;line-height:1.1;margin:1.1rem 0 .8rem}
p{color:#43516b;margin:.7rem 0 1.4rem}
button,a{font:inherit;font-weight:650;cursor:pointer;border:0;border-radius:14px;padding:.85rem 1rem;text-align:center}
button{background:#1f55dd;color:#fff;width:100%}
button:disabled{opacity:.6;cursor:progress}
a{display:block;background:#e3eafa;color:#163e9e;text-decoration:none}
small{display:block;font-size:.86rem;line-height:1.4;color:#57627c;margin:.9rem 0}
header{display:flex;gap:.45rem;align-items:center;padding:.55rem .8rem;background:white;font-size:.91rem}
header strong{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1}
header time{font-variant-numeric:tabular-nums}
header button,header a{width:auto;padding:.68rem .75rem}
iframe{display:block;min-height:0;flex:1;width:100%;border:0;background:#fff}
[hidden]{display:none}
</style></head>
<body>
<main>
<strong>Hugo</strong>
<h1 id="title">Your turn</h1>
<p role="status" id="status">You’ll control a temporary browser on Browserbase. Hugo won’t fill in details or make a booking for you here.</p>
<button id="start" disabled>Open browser</button>
<small id="note">This link opens once. You’ll have up to 2 minutes. For typing on mobile, signing in or paying, choose Open site and use your own browser.</small>
</main>
<header hidden><strong id="host"></strong><time aria-label="Time remaining"></time><a hidden rel="noreferrer noopener">Open site</a><button id="end">End</button></header>
<script nonce="${nonce}">
(() => {
  const byId = id => document.getElementById(id);
  const main = document.querySelector('main');
  const header = document.querySelector('header');
  const clock = document.querySelector('time');
  const link = document.querySelector('a');
  const start = byId('start');
  let invite = location.hash.slice(1);
  history.replaceState(null, '', '/assist');
  let handle, frame, timer;
  const post = (action, token) => fetch('/api/assist', {
    method:'POST', headers:{'Content-Type':'application/json'},
    cache:'no-store', redirect:'error', credentials:'omit',
    keepalive:action==='release', referrerPolicy:'origin',
    body: JSON.stringify({action,token})
  });
  const finish = (title, message) => {
    clearInterval(timer);
    if (frame) frame.remove();
    frame = null;
    if (handle) {
      post('release', handle).catch(() => {});
      handle = null;
    }
    main.hidden = false;
    header.hidden = true;
    byId('title').textContent = title;
    byId('status').textContent = message;
    start.hidden = true;
    byId('note').hidden = true;
    if (!link.hidden) main.append(link);
  };
  const expired = () => finish('Link unavailable', 'This link may have expired or already been used. Ask Hugo for a new link in your DM.');
  if (window.top !== window || !/^[a-zA-Z0-9_-]{43}$/.test(invite)) return expired();
  start.disabled = false;
  start.addEventListener('click', async event => {
    if (!event.isTrusted || !invite) return;
    start.disabled = true;
    start.textContent = 'Opening…';
    try {
      const pending = post('start', invite);
      invite = '';
      const response = await pending;
      if (!response.ok) return expired();
      const data = await response.json();
      const target = new URL(data.target);
      if (target.protocol !== 'https:') return expired();
      link.href = target.href;
      link.hidden = false;
      if (!data.frame) return finish('Open the site directly', 'The temporary browser couldn’t start. You can still continue on ' + target.hostname + '.');
      handle = data.handle;
      const end = Date.now() + data.remainingMs;
      const tick = () => {
        const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        clock.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
        if (!left) closed();
      };
      frame = document.createElement('iframe');
      frame.title = 'Browserbase session for ' + target.hostname;
      frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox','allow-scripts allow-same-origin');
      frame.src = data.frame;
      byId('host').textContent = target.hostname;
      document.body.append(frame);
      main.hidden = true;
      header.hidden = false;
      timer = setInterval(tick, 1000);
      tick();
    } catch { expired(); }
  });
  const closed = () => finish('Browser closed', 'If you submitted anything, check the business’s confirmation before trying again. Closing this browser doesn’t cancel a booking.');
  byId('end').addEventListener('click', closed);
  link.addEventListener('click', () => { if (handle) closed(); });
  window.addEventListener('pagehide', () => { if (handle) closed(); });
  window.addEventListener('message', event => {
    if (frame && event.source === frame.contentWindow && event.origin === 'https://www.browserbase.com' &&
        event.data === 'browserbase-disconnected') closed();
  });
})();
</script></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-src https://www.browserbase.com/devtools-fullscreen/; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
      },
    },
  );
}
