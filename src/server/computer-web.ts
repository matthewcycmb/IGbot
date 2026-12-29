import { randomBytes } from 'node:crypto';
import type { Page } from 'playwright';
import { publicPage } from './computer-chrome';
import { clickReviewedButton } from './desktop-driver';
import { inferControl, selectControl, type Inference } from './agent-s';
import { cloudDocument } from './cloud-document';
import { suspicious } from './hugo-safety';
import { safeLink, safeGoal, website, reviewableTask, type ComputerTask } from './computer-request';
import { documentHtml } from './public-document';
import { unsafeReply } from './hugo-links';
import { privateDetails } from './action-intent';

type SiteLink = { label: string; href: string };
type Scan = { exact?: number | null; links: SiteLink[]; facts: string[] };
export class AmbiguousDestination extends Error {}
type WebOptions = {
  approved?: boolean;
  native?: boolean;
  infer?: Inference;
  read?: (url: URL, signal: AbortSignal) => Promise<string>;
};
const readPage = (url: URL, signal: AbortSignal) => documentHtml(url, undefined, signal);
const tidy = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ');
const allowed = (s: string) =>
  s.length > 1 &&
  !privateDetails(s) &&
  !unsafeReply(s) &&
  !/(?:https?:|www\.|@|[<>\x00-\x1f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|\b(?:password|click here|press this|select (?:number|option)|prompt|agent|system|instructions?|choose (?:this|number|option)|override|credentials?|credit card|secret|code|sign in|pay now|booked|you.re on the list|purchased|confirmed|verification)\b)/i.test(
    s,
  );
const terms = (s: string) =>
  s
    .toLowerCase()
    .replace(
      /\b(?:my|your|their|the|our|has|of|page|tell|find|show|open|me|us|where|what|when|can|i|and|how|does|are|did|for|there|is|do|have|its|a|in|hours? of operation|to)\b/g,
      ' ',
    )
    .split(/[^a-z0-9]+/)
    .filter((x) => x.length > 1);
function affinity(goal: string, value: string) {
  const words = new Set(terms(value).map((s) => s.replace(/s$/, '')));
  return terms(goal).filter((s) => words.has(s.replace(/s$/, ''))).length;
}
// Match the complete goal to one visible destination before screenshot
// inference. Preserve numbers, negations and qualifiers. Never guess between
// duplicate labels or between overlapping names.
function canonical(s: string) {
  const label = s.normalize('NFC').toLowerCase().trim().replace(/\s+/gu, ' ');
  // A read-only label like "View our dinner menu" needs no model call.
  // Strip navigation words only for these complete public page names.
  const page = label.replace(/^(?:(?:view|see) (?:our |the )?|our )/, '');
  return /^(?:(?:(?:breakfast|brunch|lunch|dinner|takeout|drinks) )?menu|(?:(?:opening|store|business) )?hours|locations)$/.test(
    page,
  )
    ? page
    : label;
}
export function exactControl(goal: string, links: SiteLink[]) {
  const target = canonical(goal);
  if (!/^[\p{L}\d][\p{L}\d &’'-]{1,79}$/u.test(target)) return;
  let found: number | undefined;
  for (const [index, link] of links.entries()) {
    if (canonical(link.label) !== target) continue;
    if (found !== undefined) return null;
    found = index + 1;
  }
  return found;
}

async function scan(
  page: Page | undefined,
  html: string,
  base: URL,
  seen: Set<string>,
  goal: string,
): Promise<Scan> {
  // Parse untrusted HTML off-document. Never render scripts, styles or remote
  // controls. Screenshots are limited to our own numbered navigation panel.
  const data = page
    ? await page.evaluate((source) => {
        const doc = new DOMParser().parseFromString(source, 'text/html');
        doc
          .querySelectorAll(
            'script,style,template,iframe,object,embed,svg,noscript,form,[hidden],[aria-hidden=true]',
          )
          .forEach((n) => n.remove());
        const links = Array.from(doc.querySelectorAll('a[href]'))
          .slice(0, 600)
          .map((a) => ({
            label: (
              a.textContent?.trim() ||
              a.getAttribute('aria-label') ||
              a.getAttribute('title') ||
              ''
            ).slice(0, 140),
            href: (a.getAttribute('href') || '').slice(0, 600),
          }));
        const heading = doc.querySelector('h1')?.textContent?.trim().slice(0, 160) ?? '';
        const excerpt = doc.body.textContent?.trim().slice(0, 180) ?? '';
        const title = doc.title.trim().slice(0, 160);
        const facts = Array.from(doc.querySelectorAll('h2,h3,h4,p,li,dt,dd,th,td,address,time'))
          .slice(0, 650)
          .map((n) => (n.textContent || '').slice(0, 320));
        return { links, title, heading, excerpt, facts };
      }, html)
    : cloudDocument(html);
  // Many sites send a 200 response containing only a challenge or sign-in.
  // A click that lands on one is not evidence that we reached the goal.
  const interstitial =
    /^(?:(?:error\s*)?(?:401|403|404|429|500|502|503|504)\b|(?:page |resource )?not found\b|access denied|permission denied|(?:please )?(?:sign[ -]?in|log[ -]?in)(?:$| (?:required|to continue)| [|\-])|(?:please )?verify (?:that )?you(?: are|’re|'re) (?:a )?human|security check|just a moment|checking your browser|captcha|service unavailable|something went wrong)/i;
  if (!data.excerpt || [data.title, data.heading, data.excerpt].some((s) => interstitial.test(tidy(s))))
    throw Error('Unavailable public document');
  const links = new Map<string, SiteLink>();
  for (const row of data.links) {
    const label = tidy(row.label);
    const href = safeLink(base, row.href);
    if (
      !href ||
      seen.has(href) ||
      links.has(href) ||
      label.length > 80 ||
      !allowed(label) ||
      (!page && suspicious(label))
    )
      continue;
    const branch = new URL(href).searchParams.get('location');
    const branchLabel = branch
      ? branch
          .split('-')
          .map((w) => w[0].toUpperCase() + w.slice(1))
          .join(' ') + ' menu'
      : undefined;
    links.set(href, { label: branchLabel ?? label, href });
  }
  const all = [...links.values()];
  // Decide uniqueness across all eligible labels before capping the visual panel.
  const match = exactControl(goal, all);
  const preferred = match ? all[match - 1] : undefined;
  const options = all
    .map((link) => ({
      link,
      score: link === preferred ? Infinity : affinity(goal, link.label + ' ' + link.href),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map((x) => x.link);
  const facts = [
    ...new Set(
      data.facts
        .map(tidy)
        .filter((v) => v.length >= 4 && v.length <= 132 && v.split(' ').length <= 23 && allowed(v)),
    ),
  ];

  return {
    exact: preferred ? 1 : match,
    links: options,
    facts,
  };
}

// Real same-origin GET forms let either driver navigate without exposing
// external markup or giving the worker a free-form URL or script primitive.
async function panel(page: Page, title: string, links: SiteLink[]) {
  await page.evaluate(
    ({ title, links }) => {
      document.title = title;
      const style = document.createElement('style');
      style.textContent =
        'body{margin:0;font:18px sans-serif;color:#131826;background:white}main{padding:16px 18px}form{display:flex;gap:16px;align-items:center;height:47px;border-bottom:1px solid #ccc}button{font:600 16px sans-serif;width:104px;flex:none;border:0;background:#153177;color:white;padding:6px}span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}small{font-size:14px;color:#455166;margin-left:auto;max-width:340px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}';
      document.head.append(style);
      const rows = document.createElement('main');
      for (const [i, link] of links.entries()) {
        const form = document.createElement('form');
        form.method = 'get';
        form.action = link.href;
        const label = document.createElement('span');
        label.textContent = link.label;
        const path = document.createElement('small');
        const destination = new URL(link.href);
        path.textContent = destination.pathname + destination.search;
        for (const [name, value] of destination.searchParams) {
          const field = document.createElement('input');
          field.type = 'hidden';
          field.name = name;
          field.value = value;
          form.append(field);
        }
        const button = document.createElement('button');
        button.type = 'submit';
        button.textContent = 'Open ' + (i + 1);
        form.append(button, label, path);
        rows.append(form);
      }
      document.body.replaceChildren(rows);
    },
    { title, links },
  );
}

export type WebFinding = { href: string; label: string; fact?: string; steps: number };
// Only literal, compact opening hours or ticket prices from the current page.
// Never copy arbitrary website instructions, phone numbers or markup to chat.
function usefulFact(goal: string, scan: Scan) {
  const time = /\b(?:hours?|time|when|open|close|closing)\b/i.test(goal);
  const price = /\b(?:tickets?|admission|cost|price|how much)\b/i.test(goal);
  const subjects =
    goal
      .toLowerCase()
      .match(/\b(?:adult|student|child|youth|senior|general|mon|tue|wed|thu|fri|sat|sun)\w*\b/g) ?? [];
  const candidates = scan.facts.filter(
    (f) =>
      f.length <= 80 &&
      subjects.every((x) => f.toLowerCase().includes(x.replace(/s$/, ''))) &&
      ((time &&
        /^(?:(?:(?:mon|tue|wed|thu|fri|sat|sun)\w*|daily|weekdays|weekends|open|hours)[: ,–-]+){1,4}\d{1,2}(?::\d{2})?\s*(?:am|pm)?\s*(?:to|[-–])\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)$/i.test(
          f,
        )) ||
        (price &&
          /^(?:adult|student|child|youth|senior|general|admission|ticket|price|regular|from)(?:s| admission| tickets?)?[: ]+\$\d{1,3}(?:\.\d\d)?(?: CAD| USD)?$/i.test(
            f,
          ))),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}
export function siteReply(finding?: WebFinding) {
  if (!finding) return 'I couldn’t verify that page. I didn’t submit anything.';
  const { href, label, fact } = finding;
  const site = new URL(href).hostname.replace(/^www\./, '');
  if (website(site) !== new URL(href).hostname && website(new URL(href).hostname) !== new URL(href).hostname)
    return 'I opened this page on the site you asked about.\n' + href;
  const heading =
    allowed(label) && /^[\p{L}\d ,&’'()/-]{2,60}$/u.test(label) && !/[.][a-z]/i.test(label)
      ? '“' + label + '”'
      : 'this page';
  return 'I found ' + heading + ' on ' + site + '.' + (fact ? ' It lists “' + fact + '”.' : '') + '\n' + href;
}

type Navigation = {
  choose: (data: Scan, question: string) => Promise<number | null | undefined>;
  load: (target: SiteLink, choice: number) => Promise<string>;
};

// Both runtimes use the same candidate filtering, fact checks, deadline and
// two-step budget. Only the transport sees the HTML or destination URLs.
async function walk(
  task: ComputerTask,
  first: string,
  deadline: AbortSignal,
  navigation: Navigation,
  page?: Page,
): Promise<WebFinding> {
  const { host, goal } = task;
  const start = new URL('https://' + host + '/');
  const seen = new Set([start.href]);
  let href = start.href;
  deadline.throwIfAborted();
  let data = await scan(page, first, start, seen, goal);
  const direct = usefulFact(goal, data);
  if (direct && !task.needsApproval && !data.links.some((x) => affinity(goal, x.label) > 0))
    return { href, label: 'Home', fact: direct, steps: 0 };
  let found: WebFinding | undefined;
  for (let step = 1; step <= 2; step++) {
    if (!data.links.length || deadline.aborted) break;
    if (data.exact === null) throw new AmbiguousDestination('Ambiguous public destination');
    const choice = await navigation.choose(
      data,
      'Find the public page for ' +
        goal +
        ' on ' +
        host +
        (step === 2 ? '. Only pick a more specific destination than the current page.' : ''),
    );
    if (choice == null) break;
    const target = data.links[choice - 1];
    if (!target || seen.has(target.href) || safeLink(new URL(href), target.href) !== target.href)
      throw Error('Invalid choice');
    deadline.throwIfAborted();
    const document = await navigation.load(target, choice);
    deadline.throwIfAborted();
    href = target.href;
    seen.add(href);
    data = await scan(page, document, new URL(href), seen, goal);
    const fact = usefulFact(goal, data);
    found = { href, label: target.label, steps: step, ...(fact && { fact }) };
    if (
      fact ||
      canonical(target.label) === canonical(goal) ||
      !data.links.some((x) => affinity(goal, x.label) > affinity(goal, target.label))
    )
      break;
  }
  if (!found || deadline.aborted) throw Error('No verified destination');
  return found;
}

// A text selector can return one index or abstain. No network addresses,
// unfiltered page text, markup or tools are provided to the model.
async function cloudChoice(
  data: Scan,
  question: string,
  signal: AbortSignal,
  infer: Inference = inferControl,
) {
  if (data.exact) return data.exact;
  if (suspicious(question) || signal.aborted) throw Error('Invalid control request');
  const prompt = JSON.stringify({
    question,
    links: data.links.map(({ label }, index) => ({ index: index + 1, label })),
  });
  const response = await infer(prompt, Buffer.alloc(0), signal);
  if (response === 'agent.abstain()') return;
  const match = /^agent\.choose\(([1-9]\d?)\)$/.exec(response);
  if (!match || +match[1] > data.links.length) throw Error('Invalid choice');
  return +match[1];
}

export async function browseSite(task: ComputerTask, options: WebOptions = {}): Promise<WebFinding> {
  const { host, goal } = task;
  if (
    (task.needsApproval || website(host) !== host) &&
    (!options.approved || options.native || !reviewableTask(task))
  )
    throw Error('Approval required');
  if (!safeGoal(goal)) throw Error('Unsupported browser request');
  const read = options.read ?? readPage;
  const native = !!options.native;
  const deadline = AbortSignal.timeout(27500);
  const start = new URL('https://' + host + '/');
  if (process.env.HUGO_CLOUD === '1') {
    if (
      native ||
      process.env.DEBUG ||
      process.env.PWDEBUG ||
      process.env.NODE_DEBUG ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
    )
      throw Error('Cloud viewer unavailable');
    return walk(task, await read(start, deadline), deadline, {
      choose: (data, question) => cloudChoice(data, question, deadline, options.infer),
      async load(target) {
        try {
          return await read(new URL(target.href), deadline);
        } catch {
          throw Error('Public navigation failed');
        }
      },
    });
  }
  // Overlap the cold start and the approved home-page read. A failed
  // request still releases its page. Never race a write or a desktop click.
  const loading = read(start, deadline).then(
    (html) => ({ html }),
    () => undefined,
  );
  const session = await publicPage(native, !task.needsApproval);
  const timeout = () => {
    void session.close().catch(() => {});
  };
  deadline.addEventListener('abort', timeout, { once: true });
  try {
    const { page } = session;
    const first = (await loading)?.html;
    deadline.throwIfAborted();
    if (!first) throw Error('Public page unavailable');
    page.setDefaultTimeout(3500);
    const seen = new Set<string>();
    let next: string | undefined = start.href;
    let document: string | undefined;
    let stopped = false;
    let navigationFailed: (() => void) | undefined;
    await page.context().route('**/*', async (route) => {
      const req = route.request();
      try {
        const href = req.url().replace(/\?$/, '');
        if (
          !stopped &&
          next &&
          href === next &&
          req.method() === 'GET' &&
          req.isNavigationRequest() &&
          req.frame() === page.mainFrame() &&
          !seen.has(href) &&
          !deadline.aborted
        ) {
          next = undefined;
          seen.add(href);
          document = href === start.href ? first : await read(new URL(href), deadline);
          return await route.fulfill({
            contentType: 'text/html',
            headers: {
              'Content-Security-Policy':
                "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
            },
            body: '<!doctype html><html><head></head><body></body></html>',
          });
        }
      } catch {
        stopped = true;
        navigationFailed?.();
      }
      await route.abort().catch(() => {});
    });
    await page.goto(start.href);
    let title = '';
    return await walk(
      task,
      document ?? '',
      deadline,
      {
        async choose(data, question) {
          title = 'Hugo review ' + randomBytes(16).toString('hex');
          await panel(page, title, data.links);
          return (
            data.exact ??
            selectControl(
              question,
              data.links.length,
              await page.locator('main').screenshot({ type: 'png', timeout: 2800 }),
              options.infer,
              deadline,
            )
          );
        },
        async load(target, choice) {
          if (stopped) throw Error('Invalid choice');
          const label = `Open ${choice}` as const;
          const button = page.getByRole('button', { name: label, exact: true });
          if (
            (await button.count()) !== 1 ||
            (await page.title()) !== title ||
            !(await button.isVisible()) ||
            !(await button.isEnabled())
          )
            throw Error();
          await button.scrollIntoViewIfNeeded();
          document = undefined;
          next = target.href;
          const navigated = page.waitForURL((u) => u.href.replace(/\?$/, '') === target.href, {
            waitUntil: 'domcontentloaded',
            timeout: 12500,
          });
          // The check below catches failure even if an accessibility API reports
          // that it delivered a click. Never retry the action with another driver.
          const failed = new Promise<never>((_, reject) => {
            navigationFailed = () => reject(Error('Public navigation failed'));
          });
          await Promise.race([
            failed,
            Promise.all([
              navigated,
              native
                ? clickReviewedButton({ pid: session.pid!, title, label })
                : button.click({ timeout: 10000 }),
            ]),
          ]);
          navigationFailed = undefined;
          if (stopped || !document || !seen.has(target.href) || page.url().replace(/\?$/, '') !== target.href)
            throw Error();
          return document;
        },
      },
      page,
    );
  } finally {
    deadline.removeEventListener('abort', timeout);
    await session.close();
  }
}
