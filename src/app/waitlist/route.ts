import { origin, token } from '../../server/config';
import { bigWayBranches, branchURL, snappyPartyLimit } from '../../server/big-way';
import { limitedBody } from '../../server/practice-payment';
import { takeWaitlist } from '../../server/snappy-transfer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Frame-Options': 'DENY',
};

export async function POST(req: Request) {
  const gone = () => new Response(null, { status: 410, headers });
  try {
    if (
      req.headers.get('origin') !== origin() ||
      (req.headers.has('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin') ||
      req.headers.get('content-type') !== 'application/json' ||
      new URL(req.url).search
    )
      return gone();
    const { key, digits } = JSON.parse(await limitedBody(req, 128));
    if (typeof key !== 'string' || typeof digits !== 'string') return gone();
    const data = await takeWaitlist(key, digits);
    return data ? Response.json(data, { headers }) : gone();
  } catch {
    return gone();
  }
}

// No contact, token, redirect or merchant request on GET. The merchant's
// own prefill uses query parameters. Only construct those on the customer's
// device after they choose that option. No third-party scripts or analytics.
export function GET() {
  const nonce = token();
  const directory = bigWayBranches.map((b) => [b[0], branchURL(b), snappyPartyLimit(branchURL(b))]);
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer"><title>Hugo · Big Way waitlist</title>
<style nonce="${nonce}">
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:#f4f7ff;color:#111d3b;font:17px/1.48 system-ui,sans-serif;display:grid;place-items:center;min-height:100dvh}
main{width:min(100%,29rem);padding:2rem 1.5rem}
header{display:flex;align-items:center;gap:.6rem;font-size:1.25rem;font-weight:800;letter-spacing:-.04em}
header span{background:#1755ed;display:grid;place-items:center;width:2.4rem;height:2.4rem;border-radius:50%}
h1{font-size:clamp(2rem,9vw,2.55rem);line-height:1.08;letter-spacing:-.05em;margin:1.5rem 0 .85rem}
p,small{color:#42516e}small{display:block;font-size:.9rem}label{font-weight:650;font-size:.96rem}
input,button{border-radius:1rem;width:100%;font:inherit;padding:.95rem;border:1px solid #a7b7d4}
input{margin:.45rem 0 .85rem;font-size:1.45rem;letter-spacing:.5em;text-align:center;color:inherit}
button{font-weight:650;color:white;background:#154ed9;border:0;cursor:pointer;margin:.6rem 0 1rem}
button:disabled{background:#52688f;cursor:wait}a{display:block;text-align:center;color:#1647bf;padding:.65rem}
#party{padding:1rem;border-radius:1rem;background:#e2ebff;font-weight:650;color:#193874}
</style></head><body><main><header><span aria-hidden="true">🐶</span>Hugo</header>
<h1 tabindex="-1">Finish your waitlist entry</h1>
<p role="status">Snappy needs to check your browser. You’ll review your party size and tap Join on Snappy.</p>
<form autocomplete="off" hidden>
<label for="digits">Last 4 digits of your mobile number</label>
<input id="digits" type="text" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" required autocomplete="off">
<button type="submit">Check my details</button>
<small>This private link expires after 5 minutes. You get one try, so double-check those digits.</small></form>
<section hidden><p id="party"></p>
<p>Prefill puts your name and mobile number in Snappy’s web address. They may appear in browser history and site logs.</p>
<button type="button">Open prefilled form</button><a rel="noreferrer">Open a blank form instead</a></section>
<noscript>Turn on JavaScript to open this private link.</noscript></main>
<script nonce="${nonce}">
let key=location.hash.slice(1);
history.replaceState(null,'','/waitlist');
const heading=document.querySelector('h1'),statusText=document.querySelector('[role=status]');
const form=document.querySelector('form'),input=document.querySelector('input'),check=form.querySelector('button');
const review=document.querySelector('section'),prefill=review.querySelector('button'),blank=review.querySelector('a');
function closed(){
  key='';input.value='';form.hidden=review.hidden=true;prefill.onclick=null;blank.removeAttribute('href');
  heading.textContent='This link is closed';
  statusText.textContent='The link expired, was used, or the details didn’t match. Check your texts before starting a new request.';
}
if(/^[\\w-]{43}$/.test(key)) form.hidden=false;else closed();
addEventListener('pagehide',closed);
form.onsubmit=async event=>{
  event.preventDefault();
  if(!key || check.disabled || !/^[0-9]{4}$/.test(input.value))return;
  const digits=input.value,body=JSON.stringify({key,digits});
  check.disabled=input.disabled=true;check.textContent='Checking…';input.value='';
  try{
    const r=await fetch('/waitlist',{method:'POST',headers:{'Content-Type':'application/json'},body,
      cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw Error();
    const data=await r.json();
    const venue=${JSON.stringify(directory)}.find(([place,url])=>place===data.branch && url===data.url);
    if(!key || !venue || typeof data.name!=='string' || !data.name || data.name.length>96 ||
      typeof data.prefix!=='string' || !/^[2-9][0-9]{2}[2-9][0-9]{2}$/.test(data.prefix) ||
      !Number.isInteger(data.party) || data.party<1 || data.party>venue[2])throw Error();
    key='';form.hidden=true;
    heading.textContent='Big Way '+data.branch;
    statusText.textContent='You’re not on the waitlist yet. Check your details on Snappy, then tap Join the waitlist.';
    document.getElementById('party').textContent=data.party===4?'Check that 4 is selected.':
      'Choose '+data.party+' on Snappy. The form starts at 4.';
    blank.href=venue[1];review.hidden=false;heading.focus();
    prefill.onclick=()=>{
      const url=new URL(venue[1]);
      url.searchParams.set('name',data.name);
      url.searchParams.set('telephone',data.prefix+digits);
      prefill.disabled=true;
      location.replace(url.href);
    };
  }catch{closed()}
};
</script></body></html>`,
    {
      headers: {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
      },
    },
  );
}
