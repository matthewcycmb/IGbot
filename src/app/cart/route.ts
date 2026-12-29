import { origin, token } from '../../server/config';
import { limitedBody } from '../../server/practice-payment';
import { redeemCart } from '../../server/merchant-cart';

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
    const value = JSON.parse(await limitedBody(req, 100));
    const url = typeof value === 'string' && (await redeemCart(value));
    return url ? Response.json({ url }, { headers }) : gone();
  } catch {
    return gone();
  }
}
// GET and previews never redeem the link. The checkout key only reaches
// the customer's browser after a tap, never analytics, history or DM text.
export function GET() {
  const nonce = token();
  return new Response(
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer"><title>Hugo · Your cart</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;min-height:100dvh;background:#f2f5fc;color:#14203b;display:grid;place-items:center;font:17px/1.45 system-ui,sans-serif}
main{width:min(100%,28rem);padding:2rem}strong{color:#2257dd;font-weight:800;letter-spacing:-.04em;font-size:1.2rem}
h1{font-size:2.45rem;line-height:1.05;letter-spacing:-.055em;margin:1rem 0}p,small{color:#455673}
button{display:block;width:100%;border:0;border-radius:1rem;background:#2155df;color:white;font:inherit;font-weight:650;padding:1rem;margin:1.6rem 0 .8rem;cursor:pointer}button:disabled{opacity:.6}small{font-size:.87rem}
</style></head><body><main><strong>Hugo 🐶</strong><h1>Your cart is ready</h1>
<p role="status">Check the items, delivery options and final total at the store. You haven’t paid yet.</p>
<button disabled>Continue to the store →</button><small>This private link opens once and expires in 30 minutes.</small></main>
<script nonce="${nonce}">
const key=location.hash.slice(1),button=document.querySelector('button');
history.replaceState(null,'','/cart');
function closed(){
 document.querySelector('h1').textContent='This link is closed';
 document.querySelector('p').textContent='Ask Hugo for a fresh cart in your private chat.';
 button.hidden=true;button.style.display='none';document.querySelector('small').hidden=true;
}
if(!/^[\\w-]{43}$/.test(key))closed();
else button.disabled=false;
button.onclick=async()=>{
 button.disabled=true;button.textContent='Opening the store…';
 try{
  const r=await fetch('/cart',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(key),credentials:'omit',redirect:'error'});
  if(!r.ok)throw Error();
  const target=new URL((await r.json()).url);
  if(target.protocol!=='https:'||!target.pathname.startsWith('/cart/c/'))throw Error();
  location.replace(target.href);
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
