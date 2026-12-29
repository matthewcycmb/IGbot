import { cardInput } from '../../server/browser-payment';
import { after } from 'next/server';
import { z } from 'zod';
import { origin, token } from '../../server/config';
import { privateCheckout } from '../../server/private-checkout';
import { limitedBody } from '../../server/practice-payment';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
const credential = z.string().regex(/^[\w-]{43}$/);
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), token: credential }),
  z.strictObject({
    action: z.literal('approve'),
    token: credential,
    amountCents: z.int().positive(),
    currency: z.enum(['CAD', 'USD']),
    card: cardInput,
  }),
]);
export async function POST(req: Request) {
  const closed = () => Response.json({ status: 'closed' }, { headers, status: 410 });
  try {
    const site = req.headers.get('sec-fetch-site');
    if (
      !origin().startsWith('https://') ||
      req.headers.get('origin') !== origin() ||
      (site && site !== 'same-origin') ||
      new URL(req.url).search ||
      req.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      return closed();
    const data = await limitedBody(req, 9600)
      .then((body) => command.parse(JSON.parse(body)))
      .catch(() => undefined);
    if (!data) return closed();
    const result = await privateCheckout(data.token, data.action === 'approve' ? data : undefined);
    if (result && 'queued' in result && result.queued && process.env.HUGO_CLOUD === '1') {
      after(async () => {
        const { wakeCloud } = await import('../../server/cloud');
        await wakeCloud(Date.now() + 12000).catch(() => {});
      });
    }
    return result ? Response.json(result, { headers }) : closed();
  } catch {
    // The approval request may have reached the merchant. Never suggest a retry.
    return Response.json({ status: 'uncertain' }, { headers, status: 503 });
  }
}

export function GET() {
  const nonce = token();
  return new Response(
    `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer"><title>Hugo · Review order</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{margin:0;background:#f5f7fd;color:#11203a;font:16px/1.5 system-ui,sans-serif;min-height:100svh;display:grid;place-items:center}
main{width:min(100%,27rem);padding:1.6rem}header{display:flex;align-items:center;justify-content:space-between;margin-bottom:2rem;color:#164dde;letter-spacing:-.045em;font-weight:850;font-size:1.6rem}
#label{font-size:.77rem;letter-spacing:0;padding:.32rem .72rem;background:#e0e8ff;border-radius:2rem}
h1{font-size:2.25rem;line-height:1.12;letter-spacing:-.05em;margin:0 0 1rem}
section{border:1px solid #dde3ef;background:white;padding:1.25rem;border-radius:1.3rem}
p{margin:.85rem 0;color:#43516b;overflow-wrap:anywhere}strong{display:flex;justify-content:space-between;padding-top:1rem;margin-top:1rem;border-top:1px dashed #cad3e3;font-size:1.08rem}
#card-details{background:white;border-radius:1rem}button{background:#1952e5;color:white;font:inherit;font-weight:680;border:0;padding:1rem;width:100%;border-radius:1rem;cursor:pointer}button:disabled{opacity:.68;cursor:wait}
small{display:block;color:#546782;margin-top:1rem;text-align:center}[hidden]{display:none}
</style></head><body><main>
<header>hugo<span id="label">Private checkout</span></header>
<h1 id="title">Review your order</h1>
<section id="quote" hidden><b id="merchant"></b><p id="item"></p><strong>Total<span id="total"></span></strong></section>
<p id="message" role="status">Checking your private link…</p><div id="card-details"></div>
<button id="approve" hidden disabled>Review</button>
<small id="note">Never send card details in a DM.</small>
</main><script nonce="${nonce}">
(async()=>{
  const token=location.hash.slice(1);
  history.replaceState(null,'','/checkout');
  const el=id=>document.getElementById(id);
  const say=t=>{el('message').textContent=t};
  const closed=()=>say('This link is no longer active. Check the order status before you try again.');
  if(!/^[A-Za-z0-9_-]{43}$/.test(token))return closed();
  async function send(action,data){
    const r=await fetch('/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,action,...data}),redirect:'error',cache:'no-store',credentials:'omit'});
    return r.json();
  }
  const order=await send('view').catch(()=>null);
  if(!order?.merchant)return closed();
  const test=order.mode==='sandbox';
  el('label').textContent=test?'Sandbox':'Private checkout';
  el('merchant').textContent=order.merchant;
  el('item').textContent=order.description;
  el('total').textContent=order.total;
  el('quote').hidden=false;
  say(test?'Test card only. No charge, food or delivery.':'Enter your card in the secure Evervault form below. One payment only.');
  const button=el('approve');
  let card,ev;
  try{
    await new Promise((ok,fail)=>{
      const sdk=document.createElement('script');sdk.src='https://js.evervault.com/v2';
      sdk.onload=ok;sdk.onerror=fail;sdk.referrerPolicy='no-referrer';
      document.head.appendChild(sdk);
      setTimeout(fail,10000);
    });
    ev=new Evervault(order.teamId,order.appId);
    if(!test){
      card=ev.ui.card({theme:ev.ui.themes.clean()});
      card.mount('#card-details');
      card.on('change',v=>{button.disabled=!v.isComplete});
    }
  }catch{return say('The secure payment form didn’t load. Nothing submitted.')}
  button.textContent=(test?'Simulate payment · ':'Pay ')+order.total;
  button.hidden=false;
  button.disabled=!test;
  button.onclick=async()=>{
    if(button.disabled)return;
    button.disabled=true;
    let encrypted;
    try{
      if(test){
        const [number,cvc]=await Promise.all([ev.encrypt('4242424242424242'),ev.encrypt('123')]);
        encrypted={number,cvc,expMonth:'12',expYear:'2030'};
      }else{
        const c=card.values.card;
        encrypted={number:c.number,cvc:c.cvc,expMonth:String(c.expiry.month),expYear:String(c.expiry.year)};
      }
      if(![encrypted.cvc,encrypted.number].every(v=>typeof v==='string'&&v.startsWith('ev:')))throw Error();
    }catch{button.disabled=false;return say('I couldn’t secure the card details. Nothing submitted.')}
    el('card-details').replaceChildren();
    button.hidden=true;
    say('Checking the total and waiting for the receipt…');
    const result=await send('approve',{amountCents:order.amountCents,currency:order.currency,card:encrypted}).catch(()=>({status:'uncertain'}));
    if(result.status==='verified'){
      el('title').textContent=test?'Test receipt verified':'Payment confirmed';
      say('Receipt '+result.reference+(test?'. No real order or charge.':'.'));
      el('note').textContent='You can close this page.';
      return;
    }
    el('title').textContent='Payment unconfirmed';
    say((result.message|| (result.status==='uncertain'?'I couldn’t verify the receipt. Check with the merchant before trying again.':'I couldn’t finish this checkout. Check your order status before trying again.'))+(result.report?' I reported this to the team. Ref '+result.report+'.':'')+(test?' No real charge.':''));
  };
})();
</script></body></html>`,
    {
      headers: {
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          headers['Content-Security-Policy'] +
          `; script-src 'nonce-${nonce}' https://js.evervault.com; style-src 'nonce-${nonce}'; connect-src 'self' https://keys.evervault.com https://api.evervault.com; frame-src https://ui-components.evervault.com https://inputs.evervault.com`,
      },
    },
  );
}
