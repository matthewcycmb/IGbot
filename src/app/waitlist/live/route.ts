import { bigWayBranches, branchURL, snappyPartyLimit } from '../../../server/big-way';
import { token } from '../../../server/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The fragment stays in this page's memory until the visitor chooses how to
// continue. A preview fetch must never open a session or contact a merchant.
export function GET() {
  const nonce = token();
  const directory = bigWayBranches.map((b) => [b[0], branchURL(b), snappyPartyLimit(branchURL(b))]);
  return new Response(
    `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>Hugo · Big Way waitlist</title>
<style nonce="${nonce}">
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:#f4f7ff;color:#111d3b;font:17px/1.48 system-ui,sans-serif;
display:flex;flex-direction:column;height:100vh;height:100dvh;
padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
main{margin:auto;width:min(100%,29rem);padding:1.65rem 1.45rem}
header{display:flex;align-items:center;gap:.6rem;font-size:1.25rem;font-weight:800;letter-spacing:-.04em}
header span{display:grid;place-items:center;background:#1755ed;width:2.4rem;height:2.4rem;border-radius:50%}
h1{font-size:clamp(2rem,9vw,2.55rem);line-height:1.08;letter-spacing:-.05em;margin:1.5rem 0 .85rem;text-wrap:balance}
p,small{color:#42516e}small{display:block;font-size:.9rem;line-height:1.42}
label{font-size:.96rem;font-weight:650}
input,button,a{font:inherit;border-radius:1rem;width:100%;padding:.9rem}
#digits{border:1px solid #a7b7d4;color:inherit;font-size:1.45rem;letter-spacing:.5em;text-align:center;margin:.45rem 0}
label.choice{display:flex;align-items:center;gap:.6rem;min-height:48px;font-size:.9rem;font-weight:500}
#remember{width:1.25rem;height:1.25rem;flex-shrink:0;accent-color:#154ed9;margin:0}
button,a{display:block;text-align:center;text-decoration:none;font-weight:650;cursor:pointer;
background:#154ed9;color:white;border:0;margin:.6rem 0}
button:disabled{background:#52688f;cursor:wait}
#options:not([hidden])+#local,#local:not([hidden])~a{color:#1647bf;background:#e2ebff}
#session{display:flex;gap:.6rem;align-items:center;padding:.55rem .8rem;background:white;font-size:.92rem}
#session strong{flex:1;line-height:1.25;overflow-wrap:anywhere}
time{font-variant-numeric:tabular-nums}
#end{margin:0;width:auto;min-height:44px;padding:.6rem 1rem;border-radius:.8rem}
#tip{margin:0;padding:.5rem .8rem;font-size:.88rem;color:#193874;line-height:1.35}
iframe{display:block;flex:1;width:100%;min-height:0;border:0;background:#fff}
</style></head>
<body>
<main>
<header><span aria-hidden="true">🐶</span>Hugo</header>
<h1 tabindex="-1">Finish joining Big Way’s waitlist</h1>
<p role="status">Hugo can prefill Snappy for you. Browserbase in the US will receive your name, mobile number and party size.</p>
<div id="options" hidden>
<small>You’ll have up to 2 minutes to review the details, complete verification and tap Join on Snappy.</small>
<button id="start">Open private browser</button>
</div>
<button id="local" hidden>Use my browser instead</button>
<form hidden autocomplete="off">
<label for="digits">Last 4 digits of your mobile number</label>
<input id="digits" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required autocomplete="off" enterkeyhint="go">
<label class="choice"><input type="checkbox" id="remember" autocomplete="off">Remember this browser for 30 days</label>
<button type="submit">Verify and open Snappy</button>
<small>Only remember a browser you don’t share.</small>
</form>
<a hidden rel="noopener noreferrer">Open blank form on Snappy</a>
<noscript>Turn on JavaScript to use this private link.</noscript>
</main>
<div id="session" hidden>
<strong></strong><time aria-label="Time remaining"></time><button id="end">End</button>
</div>
<p id="tip" hidden>Verify and tap Join on Snappy. Check your texts for confirmation before trying again.</p>
<script nonce="${nonce}">
(() => {
  let key = location.hash.slice(1);
  history.replaceState(null, '', '/waitlist/live');
  const get = id => document.getElementById(id);
  const main = document.querySelector('main'), title = document.querySelector('h1');
  const status = document.querySelector('[role=status]'), blank = document.querySelector('a');
  const options = get('options'), start = get('start'), local = get('local');
  const form = document.querySelector('form'), digits = get('digits'), remember = get('remember');
  const bar = get('session'), tip = get('tip'), clock = document.querySelector('time');
  const secret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
  let state = 'choice', handle, frame, timer, until, pending;
  const post = (url, body, signal) => fetch(url, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    credentials:'same-origin', referrerPolicy:'origin', redirect:'error', cache:'no-store',
    signal, keepalive:url === '/api/assist'
  });
  function clear() {
    key = digits.value = '';
    remember.checked = false;
    options.hidden = local.hidden = form.hidden = bar.hidden = tip.hidden = blank.hidden = true;
    blank.removeAttribute('href');
    pending?.abort();
    pending = null;
    clearTimeout(timer);
    frame?.remove();
    frame = null;
    if (handle) {
      post('/api/assist', {action:'release', token:handle}).catch(() => {});
      handle = null;
    }
    main.hidden = false;
  }
  function finish() {
    if (state === 'closed') return;
    const live = state === 'live';
    state = 'closed';
    clear();
    title.textContent = live ? 'Browser closed' : 'This link is closed';
    status.textContent = live
      ? 'Check your texts for confirmation before trying again. Closing the browser doesn’t cancel a waitlist entry.'
      : 'This link may have expired, been used or failed verification. Check your texts before asking Hugo for a new link.';
    title.focus();
  }
  function tick() {
    if (state !== 'live') return;
    clearTimeout(timer);
    const ms = until - Date.now();
    if (ms <= 0) return finish();
    const left = Math.ceil(ms / 1000);
    clock.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    timer = setTimeout(tick, Math.min(1000, ms));
  }
  function inspector(raw) {
    const url = new URL(raw);
    const sockets = url.searchParams.getAll('wss');
    if (url.origin !== 'https://www.browserbase.com' || url.username || url.password || url.hash ||
        url.pathname !== '/devtools-fullscreen/inspector.html' || sockets.length !== 1 ||
        /api[-_]?key/i.test(decodeURIComponent(raw))) throw Error();
    const socket = new URL('wss://' + sockets[0]);
    if (!['connect.browserbase.com','connect.usw2.browserbase.com','connect.us-west-2.browserbase.com'].includes(socket.hostname) ||
        socket.username || socket.password || socket.port || socket.hash || socket.pathname.startsWith('/v1/sessions/')) throw Error();
    return url.href;
  }
  async function open(check) {
    const body = check ? {key, digits:digits.value, remember:remember.checked} : {key};
    state = 'opening';
    local.hidden = form.hidden = true;
    digits.value = '';
    options.hidden = false;
    start.disabled = true;
    start.textContent = 'Opening…';
    if (check) status.textContent = 'Preparing your form on Snappy…';
    pending = new AbortController();
    timer = setTimeout(finish, 45000);
    try {
      const response = await post('/api/waitlist/live', body, pending.signal);
      if (!response.ok) throw Error();
      const data = await response.json();
      if (state !== 'opening') return;
      pending = null;
      clearTimeout(timer);
      if (data.state === 'verify' && !check) {
        state = 'verify';
        options.hidden = true;
        title.textContent = 'One quick check';
        status.textContent = 'Use the number you gave Hugo. You get one try, so double-check the digits.';
        form.hidden = false;
        remember.checked = false;
        digits.focus();
        return;
      }
      key = '';
      if (data.state === 'ready' && secret(data.handle)) handle = data.handle;
      const venue = ${JSON.stringify(directory)}.find(([branch]) => branch === data.branch);
      if (!venue || !Number.isInteger(data.party) || data.party < 1 || data.party > venue[2]) throw Error();
      const name = 'Big Way ' + venue[0];
      if (data.state === 'fallback' && data.url === venue[1]) {
        state = 'fallback';
        clear();
        title.textContent = name;
        status.textContent = 'The private browser couldn’t open. On Snappy, select ' + data.party +
          ', check your details and tap Join. Check your texts for confirmation.';
        if (secret(data.nativeKey)) {
          key = data.nativeKey;
          local.textContent = 'Prefill in my browser';
          local.hidden = false;
        }
        blank.href = venue[1];
        blank.hidden = false;
        title.focus();
        return;
      }
      if (!handle || !Number.isFinite(data.remainingMs) || data.remainingMs <= 0) throw Error();
      const src = inspector(data.frame);
      state = 'live';
      until = Date.now() + Math.min(120000, data.remainingMs);
      frame = document.createElement('iframe');
      frame.title = 'Snappy waitlist on Browserbase';
      frame.referrerPolicy = 'no-referrer';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      frame.src = src;
      bar.querySelector('strong').textContent = name + ' · Party of ' + data.party;
      bar.hidden = tip.hidden = false;
      main.hidden = true;
      document.body.append(frame);
      tick();
    } catch { finish(); }
  }
  window.addEventListener('pagehide', finish);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('message', event => {
    if (frame && event.source === frame.contentWindow && event.origin === 'https://www.browserbase.com' &&
        event.data === 'browserbase-disconnected') finish();
  });
  if (window.top !== window || !secret(key)) return finish();
  options.hidden = local.hidden = false;
  start.onclick = event => { if (event.isTrusted && state === 'choice') open(false); };
  local.onclick = event => {
    if (!event.isTrusted || !key || (state !== 'choice' && state !== 'fallback')) return;
    const target = '/waitlist#' + key;
    finish();
    location.replace(target);
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (event.isTrusted && state === 'verify' && /^[0-9]{4}$/.test(digits.value)) open(true);
  };
  get('end').onclick = () => { if (state === 'live') finish(); };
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
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; frame-src https://www.browserbase.com/devtools-fullscreen/inspector.html; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
      },
    },
  );
}
