// Manual only. Started from check-local-haircuts.mjs --conversations with
// the offline merchant, credential-free environment and provider mocks installed.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Temporal } from '@js-temporal/polyfill';
import { localZone } from '../src/zone.ts';
import { mac } from '../src/server/config.ts';
import { salonStep, finishSalonBooking } from '../src/server/salon-flow.ts';
import { bookingRoute } from '../src/server/booking-dispatch.ts';
import { chatVoice } from '../src/server/chat-voice.ts';
import { services } from './booking-cases.ts';
import { startLinked, continueLinked, finishLinked, validLinked } from '../src/server/linked-checkout.ts';
import { documentHtml } from '../src/server/public-document.ts';

// Use the same control layouts and failure conditions against *unregistered*
// businesses. A public merchant declaration is the only source of authority.
// These services all have unambiguous labels in the public link interpreter.
const linked = process.argv.includes('--linked');
const linkServices = [
  'restaurant',
  'haircut',
  'yoga',
  'spin class',
  'pilates class',
  'massage',
  'dog grooming',
  'oil change',
  'tire rotation',
  'car wash',
  'piano lesson',
  'manicure',
  'facial',
  'pedicure',
  'tutoring',
  'studio rental',
  'swimming lesson',
  'car service',
  'personal training',
  'driving lesson',
  'bike repair',
  'guitar lesson',
  'escape room',
  'fitness class',
  'yoga class',
];

const shops = [
  'Maple Bistro',
  'North Cuts',
  'Fern Studio',
  'Harbour Ride',
  'Sky Courts',
  'Willow Spa',
  'Happy Paws',
  'Westside Garage',
  'Lakeside Auto',
  'Pixel Workshop',
  'Oak Music',
  'Cherry Nails',
  'River Skin',
  'Olive Photo',
  'Mud Studio',
  'Cedar Rooms',
  'Coast Swim',
  'Galaxy Lanes',
  'Evergreen Athletics',
  'West Driving',
  'Spoke Works',
  'Peak Wall',
  'Puzzle Lab',
  'Heritage House',
  'Moon Dance',
];
const problems = [
  'price',
  'route',
  'deposit',
  'uncertain',
  'wrong receipt',
  'pending',
  'cancel',
  'revoked',
  'staff',
  'unavailable',
];
const approvals = [
  'yea',
  'yes',
  'sounds good',
  'go ahead',
  'yep',
  'yes please',
  'ok, book it',
  'works for me',
  'sure',
  'book it',
];
const clock = (hour, minutes) =>
  (hour % 12 || 12) + (minutes ? ':' + minutes : '') + (hour >= 12 ? 'pm' : 'am');
function scenario(i, { day, zone, origin }) {
  const k = i % services.length;
  const variant = Math.floor(i / services.length);
  const service = (linked ? linkServices : services)[k],
    name = shops[k];
  const outcome =
    variant === 3 ? problems[k % problems.length] : variant === 2 && k % 5 === 4 ? 'cancel' : 'confirmed';
  const root = '/studio/' + (i + 1),
    menu = root + '/services',
    landing = root + '/availability',
    action = linked
      ? root + (i % 2 ? '/book' : '/reserve')
      : ['/book', '/appointments', '/online/reservations/submit'][i % 3];
  const staff = ['Ari', 'Lee', 'Ana', 'Rae', 'Robin'][i % 5];
  const venue = {
    id: 'venue-' + i,
    name,
    area: ['Burnaby', 'Coquitlam', 'Vancouver', 'Surrey'][variant],
    service,
    url: origin + (linked ? menu : root),
    navigate: true,
    discoverSubmit: true,
    durationMinutes: 30 + 15 * (i % 5),
    currency: 'CAD',
    timeZone: zone,
    ...(k && { staff }),
  };
  const hour = [13, 9, 14, 18][variant] + (k % 3);
  const minutes = [0, 15, 30, 45][Math.floor(k / 3) % 4];
  const value = String(hour).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  const display = clock(hour, minutes),
    later = clock(hour + 1, minutes);
  const start = new Date(
    Temporal.ZonedDateTime.from(day + 'T' + value + '[' + localZone(zone, day) + ']').epochMilliseconds,
  ).toISOString();
  const price = 20 + i,
    field = ['appointment_time', 'slot', 'time'][i % 3];
  const party = k ? undefined : [4, 2, 6, 3][variant];
  const label = party ? 'Table for ' + party : linked ? service : service + ' with ' + staff;
  const identity = name + ', ' + venue.area + ' · ' + label;
  const quote = display + ' · CAD $' + price;
  const layout = ['select', 'radio', 'buttons'][i % 3];
  const opening = (v, x) =>
    '<button type="submit" name="' + field + '" value="' + v + '">Book ' + x + '</button>';
  const control =
    layout === 'select'
      ? '<label>Choose time<select name="' +
        field +
        '" required><option disabled value="">Select</option><option value="' +
        value +
        '">' +
        quote +
        '</option></select></label>'
      : layout === 'radio'
        ? '<label><input type="radio" name="' + field + '" value="' + value + '">' + quote + '</label>'
        : opening(value, quote) +
          opening(String(hour + 1).padStart(2, '0') + value.slice(2), later + ' · CAD $' + (price + 8));
  const guest = [
    '<label>Name<input required name="full_name"></label>',
    '<label>Phone<input name="mobile" type="tel" required></label>',
  ];
  const html =
    '<!doctype html><main><h1>' +
    identity +
    '</h1><p>' +
    day +
    ' · ' +
    venue.durationMinutes +
    ' minutes</p><p>Pay at the studio. No deposit. No fees.</p><form method="post" action="' +
    action +
    '"><input type="hidden" name="date" value="' +
    day +
    '">' +
    (party ? '<input type="hidden" name="party_size" value="' + party + '">' : '') +
    (i % 2 ? guest : guest.reverse()).join('') +
    control +
    (layout === 'buttons' ? '' : '<button type="submit">Confirm appointment</button>') +
    '</form></main>';
  const code = 'WEB-' + (1000 + i);
  const receipt =
    '<h2>Booking confirmed</h2><p>' +
    identity +
    ' · ' +
    day +
    ' at ' +
    display +
    ' · CAD $' +
    price +
    '</p><p>Confirmation #' +
    code +
    '</p>';
  const changed = {
    price: html.replace(quote, display + ' · CAD $' + (price + 1)),
    route: html.replace('action="' + action + '"', 'action="/different/book"'),
    deposit: html.replace('No deposit.', 'Deposit required.'),
    staff: linked ? html.replace(name, 'Another Studio') : html.replace('with ' + staff, 'with Jordan'),
    unavailable: html.replaceAll(value, '07:00').replace(quote, '7am · CAD $' + price),
  }[outcome];
  const home = '<a href="/about">About</a><a href="' + menu + '">Book now</a>';
  const choices =
    '<a href="/slots/other">Schedule a consultation</a><a href="' +
    landing +
    '">Book ' +
    service +
    '</a><a href="/slots">View calendar</a>';
  const noProfile = variant === 2 && k % 2 === 0;
  const target = party
    ? 'a table for ' + party
    : ['dog grooming', 'yoga'].includes(service)
      ? service
      : (/^[aeiou]/.test(service) ? 'an ' : 'a ') + service;
  const opener = ['hugo book me ', 'can u book ', 'please schedule ', 'reserve ', 'could you book me '][
    k % 5
  ];
  const prompts = [
    [opener + target + ' tomorrow afternoon at ' + name],
    ['can you schedule ' + target + ' at ' + name + '?', 'tomorrow at ' + display],
    ['reserve ' + target + ' tomorrow at ' + display + ' ' + venue.url],
    ['hey hugo, please book ' + target + ' at ' + name + ' tomorrow evening'],
  ][variant];
  const calendar = variant === 0 || variant === 3 || (variant === 1 && k % 2 === 0);
  // A pause invalidates the old approval. "Go ahead" asks Hugo to show
  // the offer again. Only the following answer accepts it.
  if (variant === 1 && k % 3 === 1) prompts.push('wait', 'go ahead');
  if (variant === 1 && k % 3 === 2) prompts.push('yes?');
  if (variant === 0 && k % 4 === 3) prompts.push('actually, tomorrow at ' + display);
  if (noProfile) prompts.push('Casey Green, 604-555-01' + String(i).padStart(2, '0'));
  prompts.push(
    outcome === 'cancel'
      ? ['never mind', 'cancel', 'stop', 'scratch that'][i % 4]
      : approvals[i % 10] +
          (calendar
            ? [' and add it to my calendar', ', save it to my calendar', ' and put it on my calendar'][k % 3]
            : ''),
  );
  if (linked) {
    const first =
      [
        opener + target + ' tomorrow afternoon ',
        'can you schedule ' + target + ' ',
        'reserve ' + target + ' tomorrow at ' + display + ' ',
        'hey hugo, please book ' + target + ' tomorrow evening ',
      ][variant] + venue.url;
    const decision = prompts.at(-1);
    prompts.length = 0;
    prompts.push(first);
    if (variant === 1) prompts.push('tomorrow at ' + display);
    if (variant === 2 && k % 2 === 0) prompts.push('yea'); // missing contact isn't approval
    if (variant === 0 && k % 4 === 3) prompts.push('actually, tomorrow at ' + display);
    const phone = '604-555-01' + String(i).padStart(2, '0');
    if (variant === 1 && k % 2) prompts.push('Casey Green', phone);
    else prompts.push('Casey Green, ' + phone);
    if (variant === 2 && k % 2) prompts.push('yes?'); // uncertain approval
    prompts.push(decision);
  }
  const declaration = linked
    ? '<!doctype html><head><meta name="hugo-guest-booking" content="v1"><meta name="hugo-guest-timezone" content="' +
      zone +
      '"><meta name="hugo-guest-currency" content="CAD"><script type="application/ld+json">' +
      JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'LocalBusiness',
        name,
        address: { addressLocality: venue.area },
        potentialAction: {
          '@type': 'ReserveAction',
          target: origin + action,
          object: { '@type': 'Service', name: service, duration: 'PT' + venue.durationMinutes + 'M' },
        },
      }) +
      '</script></head>'
    : '';
  return {
    venue,
    root,
    menu,
    landing,
    action,
    html,
    home,
    services: declaration + choices,
    display,
    start,
    party,
    price,
    layout,
    outcome,
    changed,
    field,
    value,
    code,
    receipt:
      outcome === 'pending'
        ? receipt.replace('confirmed', 'pending')
        : outcome === 'wrong receipt'
          ? receipt.replace(display, later)
          : outcome === 'uncertain'
            ? '<p>Thanks</p>'
            : receipt,
    contact: { name: 'Casey Green', phone: '+160455501' + String(i).padStart(2, '0') },
    actor: mac('reservation-actor', 'case' + i),
    noProfile,
    calendar,
    prompts,
    approved: false,
    sessions: 0,
    releases: 0,
    writes: 0,
    dates: 0,
  };
}

function linkSession(s, i, env) {
  assert(!process.env.HUGO_CONCIERGE_VENUES);
  env.use(s);
  const start = Date.now(),
    events = env.events.size;
  const record = { index: i + 1, service: s.venue.service, layout: s.layout, expected: s.outcome, turns: [] };
  let draft;
  return {
    record,
    async send(text) {
      const j = record.turns.length,
        last = j === s.prompts.length - 1,
        now = env.sentAt;
      const step = j
        ? continueLinked(structuredClone(draft), text, now, 'in-' + j, {
            id: 'out-' + (j - 1),
            text: record.turns.at(-1).reply,
          })
        : await startLinked(text, now, env.zone, (url) =>
            documentHtml(url, undefined, AbortSignal.timeout(5000)),
          );
      assert(step, 'No linked action for ' + text);
      const answer = 'search' in step ? await step.search() : step;
      assert.equal(s.writes, 0);
      assert.equal(env.events.size, events);
      let response = answer.text;
      const previous = draft;
      draft = answer.draft;
      if (!last) {
        assert(draft && validLinked(draft) && !draft.delivery, response);
        const t = draft.target;
        assert.equal(t.venue.url, s.venue.url);
        assert.equal(t.venue.service, s.venue.service);
        assert.equal(t.party, s.party);
        if (t.offer) {
          assert.equal(t.offer.start, s.start);
          assert.equal(t.offer.priceCents, s.price * 100);
          assert(
            response.includes(s.venue.name) &&
              response.includes('$' + s.price + ' CAD') &&
              response.includes(new URL(s.venue.url).hostname),
            response,
          );
          if (draft.expect === 'confirm') {
            assert.match(response, /send your name and number/i);
            assert.deepEqual({ name: draft.values.name, phone: draft.values.phone }, s.contact);
          } else assert.match(response, /phone number/i);
        } else assert.match(response, /day and time/i);
        draft.question = chatVoice(response);
      } else {
        assert.equal(previous.expect, 'confirm');
        if (s.outcome === 'cancel') {
          assert(!draft);
          assert.match(response, /stopped/i);
        } else {
          assert.equal(draft?.delivery?.prompt.id, 'out-' + (j - 1), response);
          assert.equal(draft.delivery.approval, 'in-' + j);
          assert.equal(!!draft.calendar, s.calendar);
          s.approved = true;
          response = await finishLinked(
            draft,
            randomUUID(),
            s.actor,
            'meta:' + s.actor,
            async () => s.outcome !== 'revoked',
          );
        }
        const confirmed = s.outcome === 'confirmed',
          uncertain = ['uncertain', 'pending', 'wrong receipt'].includes(s.outcome);
        if (confirmed) {
          assert.match(response, /booked!/i);
          assert(response.includes(s.code) && response.includes(s.venue.name));
          assert.equal(/added.*calendar/i.test(response), s.calendar);
          assert(s.dates >= 2 && s.sessions >= 2);
        } else {
          assert.doesNotMatch(response, /booked!|added to|confirmation #/i);
          assert.match(response, uncertain ? /before trying again/i : /stopped|nothing booked/i);
        }
        assert.equal(s.writes, Number(confirmed || uncertain));
        assert.equal(env.events.size - events, Number(confirmed && s.calendar));
        assert.equal(s.sessions, s.releases);
        Object.assign(record, {
          sessions: s.sessions,
          posts: s.writes,
          calendar: env.events.size - events,
          ms: Date.now() - start,
        });
      }
      const reply = chatVoice(response);
      record.turns.push({ text, reply });
      return reply;
    },
  };
}

function session(s, i, env) {
  if (linked) return linkSession(s, i, env);
  const thread = { id: 'meta:' + s.actor, is_group: false };
  const setup = {
    name: !s.noProfile,
    phone: !s.noProfile,
    revision: 'sandbox',
    area: s.venue.area,
    calendar: false,
  };
  env.use(s);
  const events = env.events.size,
    recent = [];
  const other = { ...s.venue, id: 'other', service: 'consultation' };
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([other, s.venue]);
  const started = Date.now();
  const record = { index: i + 1, service: s.venue.service, layout: s.layout, expected: s.outcome, turns: [] };
  let draft,
    quoted = false;
  return {
    record,
    async send(text) {
      const j = record.turns.length;
      assert.equal(s.prompts[j], text);
      const last = j === s.prompts.length - 1;
      const m = { id: 'request-' + j, senderId: 'user-' + i, at: env.sentAt, text };
      const route = j ? null : bookingRoute(text);
      if (!j) {
        assert.equal(route?.method, 'browser', text);
        assert.equal(route.plan.venueId, s.venue.id);
      }
      const step = salonStep(
        thread,
        m,
        text,
        recent,
        s.actor,
        env.zone,
        draft,
        undefined,
        setup,
        route?.plan,
      );
      const answer = 'search' in step ? await step.search() : step;
      draft = answer.draft;
      assert.equal(s.writes, 0);
      assert.equal(env.events.size, events);
      let response = answer.text;
      if (!last) {
        assert(!draft?.delivery && draft, response);
        if (text === 'wait') {
          assert.match(response, /nothing booked/i);
          quoted = false;
        }
        if (text === 'go ahead' || text === 'yes?') assert.match(response, /works for u/i);
        if (draft.offer) {
          assert.equal(draft.offer.slot.start, s.start);
          assert.equal(draft.offer.slot.priceCents, s.price * 100);
          assert.equal(draft.offer.venue.id, s.venue.id);
          if (draft.expect === 'confirm' && text !== 'wait') {
            assert.match(response, /works for u/i);
            assert(response.includes(s.venue.name) && response.includes('$' + s.price + ' '));
            quoted = true;
          }
        } else assert.match(response, /day|time|people/i);
        draft.question = chatVoice(response);
        recent.push(m, {
          id: 'answer-' + j,
          senderId: 'owner',
          text: draft.question,
          at: env.sentAt,
          privateForm: true,
        });
      } else {
        assert(quoted, 'missing specific quote before decision');
        if (s.outcome === 'cancel') {
          assert(!draft);
          assert.match(response, /stopped/i);
        } else {
          assert.equal(draft?.delivery?.prompt.id, recent.at(-1).id, response);
          if (s.noProfile) assert.deepEqual(draft.contact, s.contact);
          else {
            assert(draft.saved.name && draft.saved.phone);
            draft.contact = s.contact;
          }
          assert.equal(!!draft.addCalendar, s.calendar);
          s.approved = true;
          response = await finishSalonBooking(
            draft,
            randomUUID(),
            s.actor,
            thread,
            async () => s.outcome !== 'revoked',
          );
          if (s.outcome === 'confirmed') {
            assert.match(response, /booked!/i);
            assert(
              response.includes(s.code) &&
                response.includes(s.venue.name) &&
                response.includes('$' + s.price + ' '),
            );
            assert.equal(/added.*calendar/i.test(response), s.calendar);
          } else if (['uncertain', 'pending', 'wrong receipt'].includes(s.outcome))
            assert.match(response, /before trying again/i);
          else assert.match(response, /stopped|changed|nothing booked/i, response);
        }
        const confirmed = s.outcome === 'confirmed';
        if (!confirmed) assert.doesNotMatch(response, /booked!|added to|confirmation #/i);
        assert.equal(
          s.writes,
          Number(confirmed || ['uncertain', 'pending', 'wrong receipt'].includes(s.outcome)),
        );
        assert.equal(env.events.size - events, Number(confirmed && s.calendar));
        assert.equal(s.sessions, s.releases);
        assert(s.sessions >= 1);
        if (confirmed) assert(s.dates >= 2 && s.sessions >= 2);
        Object.assign(record, {
          sessions: s.sessions,
          posts: s.writes,
          calendar: env.events.size - events,
          ms: Date.now() - started,
        });
      }
      const reply = chatVoice(response);
      record.turns.push({ text, reply });
      return reply;
    },
  };
}

// The visible tab supplies each utterance and acknowledges the previous DOM
// output. A single-use sequence number prevents parallel or repeated turns.
const html = String.raw`<!doctype html><meta charset="utf-8"><title>Hugo · Booking checks</title>
<style>body{font:17px system-ui;color:#183049;margin:5vh auto;width:min(92%,670px)} h1{font-size:32px}button,progress{width:100%;height:46px}button{border:0;border-radius:20px;background:#225cca;color:white;font:inherit;cursor:pointer}p{border-radius:20px;padding:14px 18px;line-height:1.4;max-width:84%;overflow-wrap:anywhere;white-space:pre-wrap}p:nth-child(odd){background:#225cca;color:white;margin-left:auto}p:nth-child(even){background:#eef3fb}small{color:#495970}progress{accent-color:#225cca}article{margin:18px 0}h3{font-size:17px}</style>
<h1>Hugo · Booking checks</h1><small>100 private conversations · Local test merchants · Simulated calendars</small>
<progress max="100" value="0"></progress><h3>Ready</h3><button>Start 100 checks</button><article aria-live="polite"></article><output></output>
<script>
const get=s=>document.querySelector(s), thread=get('article'),button=get('button'),info=get('h3');
const bubble=t=>{const p=document.createElement('p');p.textContent=t;thread.append(p);return p};
const capability=location.hash.slice(1);history.replaceState({},'','/');
button.onclick=async()=>{
 button.disabled=true;button.hidden=true;
 let seq=0,checked=0,current=-1,post={};
 try{
 for(;;){
  const r=await fetch('/turn',{method:'POST',headers:{'Content-Type':'application/json','X-Run':capability},body:JSON.stringify({...post,seq:seq++})});
  if(!r.ok)throw Error('HTTP '+r.status);
  const data=await r.json();
  post={};
  if(data.reply){
   bubble(data.reply);
   await new Promise(done=>setTimeout(done,25));
   post.displayed=thread.lastChild.innerText;
   if(post.displayed!==data.reply)throw Error('Reply mismatch');
   checked++;
  }
  get('progress').value=data.finished;
  get('output').textContent=checked+' replies checked · '+data.errors+' failures';
  if(data.done){info.textContent=data.finished+' complete · '+(data.finished-data.errors)+' passed';break}
  if(data.next){
   if(data.index && current!==data.index){
    current=data.index;thread.replaceChildren();
    info.textContent=current+'/100   ·   '+data.service;
   }
   post.text=bubble(data.next).innerText;
  }
 }
 }catch(e){info.textContent='Stopped · '+e.message}
};
</script>`;

export async function runInBrowser(env) {
  assert.equal(services.length, 25);
  assert.equal(new Set(linkServices).size, services.length);
  // The inventory snapshot is for tomorrow. Keep the same relative day even
  // when a manual run starts minutes before midnight.
  env.sentAt = Temporal.ZonedDateTime.from(env.day + 'T12:00[' + localZone(env.zone, env.day) + ']')
    .subtract({ days: 1 })
    .toInstant()
    .toString();
  const tasks = Array.from({ length: 100 }, (_, i) => scenario(i, env));
  assert.equal(new Set(tasks.map((s) => s.prompts[0])).size, 100);
  const token = randomBytes(24).toString('hex');
  const dir = linked ? '.local/launch/linked' : '.local/launch/autonomy';
  mkdirSync(dir, { recursive: true });
  let index = 0,
    seq = 0,
    active,
    previous,
    errors = 0,
    inFlight = false,
    origin;
  const records = [];
  const next = () => {
    const s = tasks[index];
    active = session(s, index, env);
    return { index: index + 1, next: s.prompts[0], service: s.venue.service };
  };
  const server = createServer(async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader(
      'content-security-policy',
      "default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline';connect-src 'self';frame-ancestors 'none'",
    );
    if ('http://' + req.headers.host !== origin) return res.writeHead(403).end();
    if (req.method === 'GET' && req.url === '/')
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    if (
      req.method !== 'POST' ||
      req.url !== '/turn' ||
      req.headers.origin !== origin ||
      req.headers['x-run'] !== token ||
      Number(req.headers['content-length']) > 4096 ||
      inFlight
    )
      return res.writeHead(403).end();
    inFlight = true;
    try {
      let input = '';
      for await (const chunk of req) {
        input += chunk;
        if (input.length > 4096) throw Error();
      }
      const { seq: n, displayed, text } = JSON.parse(input);
      assert.equal(n, seq++);
      assert.equal(displayed, previous);
      const result = {};
      const s = tasks[index];
      if (text) {
        assert.equal(text, s.prompts[active.record.turns.length]);
        try {
          result.reply = await active.send(text);
          const after = s.prompts[active.record.turns.length];
          if (after) result.next = after;
        } catch (e) {
          active.record.error = String(e.message).slice(0, 350);
          console.log(
            'Failed',
            index + 1,
            s.venue.service,
            s.outcome,
            text,
            active.record.error,
            e.stack?.split('\n').find((l) => l.includes('action-browser.mjs')),
          );
          errors++;
        }
        if (!result.next) {
          records.push(active.record);
          index++;
          writeFileSync(dir + '/dialogues.json', JSON.stringify(records, null, 2));
          if (index % 10 === 0) console.log(index, 'complete', errors, 'errors');
        }
      } else if (index === 100) result.done = true;
      else Object.assign(result, next());
      previous = result.reply;
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ...result, finished: index, errors }));
      if (result.done) server.close();
    } catch (e) {
      console.error(e);
      res.writeHead(400).end();
      server.close();
      errors++;
    } finally {
      inFlight = false;
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  console.log(origin + '/#' + token);
  const timeout = setTimeout(() => server.close(), 900000);
  await new Promise((resolve) => server.on('close', resolve));
  clearTimeout(timeout);
  assert.equal(index, 100);
  assert.equal(errors, 0);
  console.log('All browser acknowledgments received', seq, 'requests');
}
