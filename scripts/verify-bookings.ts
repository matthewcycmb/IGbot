// Offline browser contract suite. No credentials, live providers, order or DM APIs.
// The only simulated boundary is transport: batched documents and submit events
// replace separate Browserbase sessions, HTTP posts and merchant responses.
import { chromium, type Page } from 'playwright';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import {
  readBookingForm,
  listing,
  rehearseBooking,
  confirmation,
  type View,
} from '../src/server/concierge-browser';
import { matchBrowserPlan, merchantTurn } from '../src/server/concierge-routing';
import { parseSalonTurn } from '../src/server/salon-language';
import { scenario, total, type Case } from './booking-cases';
import type { SalonSlot } from '../src/server/salon-types';

type Fill = {
  html: string;
  slot: string;
  value: string;
  name: string;
  phone: string;
  placeholder: { name: string; phone: string };
};
type Frame = { html: string; endpoint: string };
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const chunk = 100;
const out = '.local/booking-qa';
const key = process.argv[2] ?? 'all';
const start = Date.now();
const indices =
  key === 'all'
    ? Array.from({ length: total }, (_, i) => i)
    : key === 'smoke'
      ? Array.from(
          { length: 250 },
          (_, i) =>
            Math.floor(i / 10) * 4000 +
            (Math.floor(i / 10) % 8) * 500 +
            (i % 10) * 50 +
            (i % 5) * 10 +
            (i % 10),
        )
      : key === 'sample'
        ? Array.from({ length: 1000 }, (_, i) => (i * 7919) % total)
        : key.split(',').map(Number);
if (
  indices.some((i) => !Number.isInteger(i) || i < 0 || i >= total) ||
  !indices.length ||
  new Set(indices).size !== indices.length
)
  throw Error('Pass all, smoke, sample or comma separated unique case numbers');
const codeFiles = [
  'scripts/verify-bookings.ts',
  'scripts/booking-cases.ts',
  'src/server/concierge-browser.ts',
  'src/server/concierge-routing.ts',
  'src/server/salon-language.ts',
  'src/server/appointment-plan.ts',
  'src/server/form-fields.ts',
  'src/server/hugo-safety.ts',
  'src/zone.ts',
];
const version = () => digest(codeFiles.map((f) => digest(readFileSync(f, 'utf8'))).join(''));
const fingerprint = version();
const chrome = ['/Applications/Google Chrome.app', '/opt/google/chrome/chrome'].some((p) => existsSync(p));
const results: string[] = [];
const hashes = new Set<string>();
const tasks = new Set<string>();
const counts: Record<string, number> = {};
const byService: Record<string, Record<string, number>> = {};
const errors: Record<string, number> = {};
let blocked = 0;
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}
function increment(row: Record<string, number>, key: string) {
  row[key] = (row[key] ?? 0) + 1;
}
async function views(p: Page, rows: Frame[]) {
  return JSON.parse(
    await p.evaluate((packed) => {
      const rows: Frame[] = JSON.parse(packed);
      const out: (View | null)[] = [];
      for (const item of rows) {
        document.body.innerHTML = item.html;
        try {
          out.push((window as unknown as { readForm: (endpoint: string) => View }).readForm(item.endpoint));
        } catch {
          out.push(null);
        }
      }
      document.body.replaceChildren();
      return JSON.stringify(out);
    }, JSON.stringify(rows)),
  ) as (View | null)[];
}
async function submit(p: Page, fills: Fill[]) {
  return p.evaluate((rows) => {
    const out: { captured: string[]; url: string; method: string }[] = [];
    for (const r of rows) {
      document.body.innerHTML = r.html;
      const form = document.forms[0];
      const captured: string[] = [];
      form.onsubmit = (event) => {
        event.preventDefault();
        const data = new FormData(form, event.submitter);
        const body = new URLSearchParams();
        data.forEach((v, k) => body.append(k, String(v)));
        captured.push(body.toString());
      };
      const option = form.elements.namedItem(r.slot);
      if (option instanceof HTMLSelectElement) option.value = r.value;
      else
        form
          .querySelector<HTMLInputElement>(
            'input[type=radio][name="' + r.slot + '"][value="' + r.value + '"]',
          )
          ?.click();
      for (const k of ['name', 'phone'] as const) {
        const el = form.elements.namedItem(r[k]) as HTMLInputElement;
        el.value = r.placeholder[k];
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      form.querySelector<HTMLElement>('[type=submit]')!.click();
      out.push({ captured, url: form.action, method: form.method });
    }
    document.body.replaceChildren();
    return out;
  }, fills);
}
type State = {
  s: Case;
  hash: string;
  stage: string;
  error?: string;
  result?: string;
  slot?: SalonSlot;
  payload?: URLSearchParams;
  fill?: Fill;
  proof?: string;
};
function request(s: Case) {
  process.env.HUGO_CONCIERGE_VENUES = JSON.stringify([s.venue]);
  const plan = matchBrowserPlan(s.dm);
  check(plan?.venueId === s.venue.id && plan.service === s.venue.service, 'wrong route');
  const turn = merchantTurn(s.dm, s.venue, plan, true);
  check(plan.party === s.party, 'party size');
  const parsed = parseSalonTurn(turn.body, s.now, s.venue.timeZone);
  check(
    parsed.window?.from === s.start && Date.parse(parsed.window.until) === Date.parse(s.start) + 60000,
    'time window',
  );
  return parsed.window;
}
function record(r: State) {
  const { s, hash } = r;
  const actual = r.error ? 'failed' : r.result;
  check(actual, 'missing result');
  const ok = s.expected === actual;
  increment(counts, ok ? actual : 'failed');
  increment((byService[s.venue.service] ??= {}), ok ? actual : 'failed');
  if (!ok) {
    const why = r.stage + ' ' + (r.error ?? actual);
    increment(errors, why);
    if (errors[why] <= 3) console.error(s.i, s.dm, s.caseType, why);
  }
  results.push(
    [s.i, hash, s.expected, actual, r.stage, r.error ?? '', r.slot?.id ?? '', r.proof ?? ''].join('\t'),
  );
}
async function batch(page: Page, ids: number[]) {
  const rows: State[] = ids.map((i) => {
    const s = scenario(i);
    // Exclude labels, sequence numbers and expected outcomes from identity.
    const hash = digest(JSON.stringify([s.dm, s.now, s.venue, s.first, s.second, s.contact, s.receipt]));
    check(!hashes.has(hash), 'duplicate browser challenge ' + i);
    hashes.add(hash);
    tasks.add(JSON.stringify([s.dm, s.now, s.venue.timeZone]));
    return { s, hash, stage: 'intent' };
  });
  // Fork only after a common request has an independently checked quote.
  // Every fork has its own fresh DOM inspection, authorization and outcome.
  const bases = new Map<string, number>();
  const initial: Frame[] = [];
  const indices = rows.map(({ s }) => {
    const signature = JSON.stringify([s.dm, s.now, s.venue, s.first]);
    if (!bases.has(signature)) {
      bases.set(signature, initial.length);
      initial.push({ html: s.first, endpoint: s.endpoint });
    }
    return bases.get(signature)!;
  });
  const documents = await views(page, [
    ...initial,
    ...rows.map(({ s }) => ({ html: s.second, endpoint: s.endpoint })),
  ]);
  const quotes: SalonSlot[] = [];
  for (const [i, r] of rows.entries()) {
    const { s } = r;
    try {
      const index = indices[i];
      if (!quotes[index]) {
        const window = request(s);
        r.stage = 'initial';
        const first = documents[index];
        check(first, 'unreadable initial page');
        const offers = listing(first, s.venue, s.date, s.party);
        const choices = offers.slots.filter(
          (x) => x.slot.start >= window.from && x.slot.start < window.until,
        );
        check(choices.length === 1 && offers.slots.length === 2, 'wrong availability');
        quotes[index] = choices[0].slot;
      }
      r.slot = quotes[index];
      check(r.slot.start === s.start && r.slot.priceCents === s.cents, 'wrong quote');
      r.stage = 'approval';
      const approval = parseSalonTurn('yea', s.now, s.venue.timeZone, { expect: 'confirm' });
      check(approval.confirm, 'affirmative rejected');
      r.stage = 'recheck';
      const second = documents[initial.length + i];
      let fresh;
      if (second)
        try {
          fresh = listing(second, s.venue, s.date, s.party);
        } catch (e) {
          if (!(e instanceof Error && e.message === 'Unverified booking page')) throw e;
        }
      const next = second && fresh && rehearseBooking(second, fresh, r.slot);
      if (!next) {
        r.result = 'stopped';
        continue;
      }
      const { controls, value, body, placeholder } = next;
      r.fill = {
        html: s.second,
        slot: controls.slot.name,
        name: controls.name.name,
        phone: controls.phone.name,
        value,
        placeholder,
      };
      r.payload = body;
    } catch (e) {
      r.error = (e as Error).message;
    }
  }
  const actions = rows.filter((r) => r.fill);
  const posts = await submit(
    page,
    actions.map((r) => r.fill!),
  );
  for (const [i, r] of actions.entries()) {
    const { s } = r;
    try {
      r.stage = 'submission';
      const post = posts[i];
      check(
        post.captured.length === 1 && post.url === s.endpoint && post.method === 'post',
        'wrong submit count or destination',
      );
      check(post.captured[0] === r.payload!.toString(), 'rehearsal body mismatch');
      const payload = new URLSearchParams(post.captured[0]);
      payload.set(r.fill!.name, s.contact.name);
      payload.set(r.fill!.phone, s.contact.phone);
      check(
        payload.size === Object.keys(s.body).length && isDeepStrictEqual(Object.fromEntries(payload), s.body),
        'wrong booking fields',
      );
      r.proof = digest(payload.toString());
      r.stage = 'receipt';
      let reference;
      try {
        reference = confirmation(s.receipt, s.venue, r.slot!, s.party);
      } catch (e) {
        if (!(e instanceof Error && e.message === 'Unverified booking page')) throw e;
      }
      if (reference !== undefined) check(reference === s.code, 'wrong confirmation code');
      r.result = reference ? 'confirmed' : 'uncertain';
    } catch (e) {
      r.error = (e as Error).message;
    }
  }
  for (const r of rows) record(r);
}
async function main() {
  Object.assign(process.env, {
    HUGO_WEB_ENABLED: '1',
    HUGO_CONCIERGE: '1',
    HUGO_VAPI_LIVE: '0',
    APPROVED_SCOPE: 'off',
  });
  const browser = await chromium.launch({
    channel: chrome ? 'chrome' : undefined,
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  let browserVersion = '';
  try {
    browserVersion = browser.version();
    const pages = key === 'all' ? 2 : 1;
    await Promise.all(
      Array.from({ length: pages }, async (_, worker) => {
        const page = await browser.newPage({
          offline: true,
          serviceWorkers: 'block',
          acceptDownloads: false,
        });
        await page.route('**/*', (r) => {
          blocked++;
          return r.abort();
        });
        await page.context().routeWebSocket('**/*', (s) => {
          blocked++;
          s.close();
        });
        await page.addScriptTag({ content: 'window.readForm=' + readBookingForm.toString() });
        for (let n = worker * chunk; n < indices.length; n += chunk * pages) {
          await batch(page, indices.slice(n, n + chunk));
          if (results.length % 1000 === 0)
            console.log(results.length, counts, Math.round((Date.now() - start) / 1000) + 's');
        }
      }),
    );
  } finally {
    await browser.close();
  }
  results.sort((a, b) => parseInt(a) - parseInt(b));
  const log = results.join('\n') + '\n';
  const summary = {
    version: fingerprint,
    unchanged: fingerprint === version(),
    browserVersion,
    tests: results.length,
    distinct: hashes.size,
    requests: tasks.size,
    blocked,
    counts,
    byService,
    errors,
    elapsedMs: Date.now() - start,
    resultHash: digest(log),
  };
  console.log(JSON.stringify({ ...summary, byService: undefined }));
  if (key === 'all') {
    mkdirSync(out, { recursive: true });
    writeFileSync(out + '/results.tsv.gz', gzipSync(log, { level: 1 }));
    writeFileSync(out + '/report.json', JSON.stringify(summary, null, 2) + '\n');
  }
  if (!summary.unchanged || blocked || counts.failed || results.length !== indices.length)
    process.exitCode = 1;
}
await main();
