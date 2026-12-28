import { suspicious } from './hugo-safety';
import { privateDetails } from './action-intent';
import { publicCitation, unsafeReply } from './hugo-links';

// Public front doors, never credentials or templates from a chat message.
// Only the operator can extend this list. Links stay within that exact origin.
const sites: Record<string, string> = {
  'big way': 'www.bigwayhotpot.com',
  bigway: 'www.bigwayhotpot.com',
  'big way hot pot': 'www.bigwayhotpot.com',
  nuba: 'www.nuba.ca',
  'science world': 'www.scienceworld.ca',
  'vancouver aquarium': 'www.vanaqua.org',
  translink: 'www.translink.ca',
  'granville island': 'granvilleisland.com',
  'grouse mountain': 'www.grousemountain.com',
  'van dusen': 'vandusengarden.org',
  'donair dude': 'donairdude.com',
  whitespot: 'www.whitespot.ca',
  'white spot': 'www.whitespot.ca',
  'hollywood theatre': 'www.hollywoodtheatre.ca',
  'commodore lanes': 'commodorelanes.ca',
  'grandview lanes': 'www.grandviewbowling.com',
  cineplex: 'www.cineplex.com',
  'vancouver art gallery': 'www.vanartgallery.bc.ca',
  canada: 'www.canada.ca',
  'bc ferries': 'www.bcferries.com',
  yvr: 'www.yvr.ca',
  'canada place': 'www.canadaplace.ca',
};
export type ComputerTask = { host: string; goal: string; desktop: boolean; needsApproval?: true };
export const computerHelp =
  'Try “Hugo, open nuba.ca and find the Kitsilano menu.” I can follow public links on supported sites. Bookings need a connected venue and private approval.';
const root = /^(?:[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?\.)+[a-z]{2,24}$/;
export function publicHost(host: string) {
  return (
    host.length <= 128 &&
    root.test(host) &&
    !!publicCitation('https://' + host + '/') &&
    !/(^|\.)(?:xn--|login\.|accounts?\.|mail\.|admin\.|auth\.|webhook\.|intranet\.|api\.)|(?:^|\.)(?:example|test|home|lan|arpa|corp|private|alt|localhost|example\.(?:net|com|org))$|\d{5}/.test(
      host,
    )
  );
}
export function website(input: string) {
  const name = input
    .toLowerCase()
    .trim()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
    .replace(/(?:’s|'s)? (?:website|site|homepage)$/, '');
  if (Object.hasOwn(sites, name)) return sites[name];
  if (!root.test(name)) return;
  const custom = (process.env.HUGO_PUBLIC_SITES ?? '')
    .split(',')
    .slice(0, 120)
    .map((x) => x.toLowerCase().trim());
  return [...Object.values(sites), ...custom].find(
    (host) => publicHost(host) && (host === name || host === 'www.' + name),
  );
}
const write =
  /\b(?:book(?:ing)? (?:us |me )?(?:a |the )?(?:table|room|ticket|flight|for)|join|sign ?(?:up|in)|log ?in|send (?!me (?:a |the )?link)|submit|reserve (?:a|the|us|me)|pay|buy|purchase|checkout|delete|approve|confirm|upload|download|run|execute|install|cancel|apply|click|post|like|share|message|email|password|account|checkout|payment|profile|code|terminal|shell|clipboard|files?|cookies?|admin)\b/i;

export function safeGoal(goal: string) {
  return (
    goal.length >= 2 &&
    goal.length <= 115 &&
    goal.trim() === goal &&
    /^[\p{L}\d $.,?’'&-]+$/u.test(goal) &&
    !write.test(goal) &&
    !privateDetails(goal) &&
    !unsafeReply(goal) &&
    !/\d{5}|\b(?:secret|instructions?|token|private|internal|other chats?|home address)\b/i.test(goal)
  );
}
export function reviewableTask(task: ComputerTask) {
  return (
    task.needsApproval === true && task.desktop === false && publicHost(task.host) && safeGoal(task.goal)
  );
}
export function actionInstruction(text: string) {
  return text.replace(
    /^(?:(?:can|could|will|would) (?:you|u) )?(?:please )?(?:use|using) (?:your |the )?(?:computer use|computer|desktop|browser|agent s)[, ]+(?:to )?(?=(?:join|sign|book|reserve|draft|add|schedule|create|remind|buy|order)\b)/i,
    '',
  );
}

export function computerRequest(text: string): ComputerTask | string | undefined {
  let q = text
    .normalize('NFKC')
    .trim()
    .replace(/^(?:(?:can|could|will|would) (?:you|u) )?(?:please )?/i, '')
    .replace(/[.!?]+$/, '');
  const explicit =
    /^(?:\/web\b|(?:use|using) (?:your |the )?(?:computer|desktop|browser|agent s|computer use)\b)/i.test(q);
  const desktop = /^(?:use|using) (?:your |the )?(?:computer|desktop|computer use)\b/i.test(q);
  if (explicit)
    q = q.replace(
      /^(?:\/web|(?:use|using) (?:your |the )?(?:computer use|computer|desktop|browser|agent s))[, ]*(?:to )?/i,
      '',
    );
  if (
    /^(?:what can you do with (?:a |the |your )?(?:computer|browser)|use (?:a |the |your )?(?:computer|browser)|browse (?:the )?(?:web|internet)|computer use)$/i.test(
      q,
    )
  )
    return computerHelp;
  if (
    !explicit &&
    !/^(?:open|visit|go to|browse|check out|look on|look at|navigate to|head to|find|check|look up) /i.test(q)
  )
    return;
  const first =
    /^(?:open|visit|go to|browse|check out|look on|look at|navigate to|head to) (.+?)(?:,? (?:and |then |and then )|, | for )(?:(?:find|show|check|look for|look up|get|open|pull up|tell) (?:us |me )?)?(.+)$/i.exec(
      q,
    );
  const last = /^(?:find|check|look up|show|get) (?:us |me )?(.+?) (?:on|at|from|using) (.+)$/i.exec(q);
  const source = first?.[1] ?? last?.[2];
  const goal = (first?.[2] ?? last?.[1] ?? '').replace(/^(?:the |their )/i, '').trim();
  if (!source) return explicit ? computerHelp : undefined;
  const host = website(source);
  const domain = source
    .toLowerCase()
    .trim()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '');
  if (!host && !publicHost(domain))
    return explicit || /\.[a-z]{2,}\b/i.test(source)
      ? 'I need the public site name without a path, like nuba.ca. ' + computerHelp
      : undefined;
  if (privateDetails(text) || suspicious(text) || !safeGoal(goal))
    return 'I can check a public page. For a booking, send the place, date, time and party size in one message.';
  if (!host) return { host: domain, goal, desktop: false, needsApproval: true };
  return { host, goal, desktop };
}

// Navigable destinations must be ordinary, readable same-site pages. Follow
// only literal links discovered on the current page. No action URLs or forms.
export function safeLink(base: URL, raw: string) {
  // A branch menu can have the same path as every other location. Keep
  // only this site's published, non-mutating location selector.
  if (
    base.origin === 'https://www.nuba.ca' &&
    /^(?:https:\/\/www\.nuba\.ca)?\/menu\?location=(?:kitsilano|yaletown|gastown|mount-pleasant)$/.test(raw)
  ) {
    const href = new URL(raw, base).href;
    return href === base.href ? undefined : href;
  }
  if (!raw || raw.length > 220 || /[?#%\\\s@;]|(?:^|\/)\.\.(?:\/|$)/.test(raw)) return;
  const url = URL.parse(raw, base);
  if (
    !url ||
    url.origin !== base.origin ||
    url.username ||
    url.password ||
    !publicCitation(url.href) ||
    url.href === base.href ||
    !/^\/(?:[a-z0-9][a-z0-9_-]{0,65}\/){0,6}(?:[a-z0-9][a-z0-9_-]{0,65}(?:\.html?)?)?$/i.test(url.pathname) ||
    /(?:^|[\/_-])(?:admin|management|api|auth|login|logout|sign-?in|sign-?out|register|account|password|order|profile|download|token|checkout|pay|cart|join|delete|remove|reset|callback|redirect|upload|approve|confirm|subscribe|unsubscribe|cancel|track|forward|accept|add|submit|invite|edit|update|users?|manage|oauth|session|delete|export|private|verify|activate|send|purchase|buy|wp-admin|wp-json)(?:[\/._-]|$)|\d{7}/i.test(
      url.pathname,
    )
  )
    return;
  return url.href;
}
