import { tableBrowser } from './table-browser';
import type { Message } from '../planner';
import type { documentHtml } from './public-document';
import {
  bigWayBranches,
  branchURL,
  branchName,
  branchHandoff,
  branchSelection,
  requestedBranch,
  isBigWay,
} from './big-way';
import type { FormDraft } from './form-fields';

type Browser = Pick<typeof import('./snappy-browser'), 'inspectSnappy' | 'submitSnappy'>;
export type FormTransport = (typeof documentHtml | Browser) & {
  concierge?: import('./concierge-jobs').PhoneTools;
  salon?: import('./salon-flow').SalonTools;
  linked?: import('./linked-checkout').LinkedTools;
  testOrderStatus?: typeof import('./zinc-sandbox').checkZincSandbox;
  testOrder?: typeof import('./zinc-sandbox').runZincSandbox;
};
export function documentTransport(transport?: FormTransport) {
  if (typeof transport === 'function') return transport;
  if (transport || process.env.NODE_TEST_CONTEXT) throw Error('No document reader');
}
export async function waitlistBrowser(transport?: FormTransport): Promise<Browser> {
  if (typeof transport === 'function' || (!transport && process.env.NODE_TEST_CONTEXT))
    throw Error('No browser');
  return transport ?? import('./snappy-browser');
}

// Local Chrome is the default outside the cloud. In the cloud, only an
// explicitly connected remote browser may handle the separate signup.
export function waitlistEngine() {
  if (process.env.HUGO_CLOUD !== '1') return 'local';
  const driver = tableBrowser(process.env, undefined, 'snappy');
  return driver?.remote ? driver.binding : undefined;
}
export function enabledBranch(url: string) {
  if (process.env.HUGO_WEB_ENABLED !== '1' || !waitlistEngine()) return;
  const enabled = process.env.HUGO_BIG_WAY_STORES?.split(',').map((id) => id.trim());
  return bigWayBranches.find((branch) => enabled?.includes(String(branch[2])) && branchURL(branch) === url);
}

// An immediate booking request can offer the live queue. Never treat a
// future reservation, lookup or another person's selection as a signup.
export function joinRequest(text: string, lead?: Message, url?: URL) {
  if (lead && (!branchSelection(text) || url)) return;
  const request = lead?.text ?? text;
  const join =
    /\b(?:join|put (?:me|us) on|add (?:me|us) to|get (?:(?:me|us) )?(?:on|in|onto)|sign (?:me|us) up)\b/i.test(
      request,
    );
  const book = /\b(?:book|reserve|make (?:me |us )?(?:a )?reservation)\b/i.test(request);
  if (!join && !(book && isBigWay(request))) return;
  const words = request.replace(/https?:\/\/\S+/gi, '');
  const stopped = /\b(?:cancel|stop|never|don['’]?t|not|already|remind|instead|or)\b/i;
  const day =
    /\b(?:tomorrow|tmr|tmrw|tmw|later|tonight|today at|next|sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)\b/i;
  const date = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* +\d|\d[-/]\d/i;
  const time =
    /\b(?:(?:at|in) \d{1,2}|noon|midnight|morning|evening|lunch|dinner|hours?|minutes?)\b|\d\s*(?:[ap]\.?m\b|:\d)/i;
  if ([stopped, day, date, time].some((rule) => rule.test(words))) return;
  if (!url && !isBigWay(request)) return;
  // A shared store link must not silently override a different named branch.
  const named = requestedBranch(url ? words : text);
  const branch = url ? bigWayBranches.find((b) => url.href === branchURL(b)) : named;
  if (!branch || (named && named !== branch)) return;
  const [name, street] = branch;
  const target = branchURL(branch);
  const label = 'Big Way ' + name;
  return {
    street,
    place: branchName(name, text),
    request,
    spec: {
      label,
      url: target,
      button: 'Join waitlist',
      timeZone: 'America/Vancouver',
    } satisfies FormDraft['spec'],
    handoff: branchHandoff(branch, text),
  };
}
