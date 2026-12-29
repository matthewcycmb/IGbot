import { bigWayBranches, branchURL } from './big-way';
import { tableBrowser } from './table-browser';
import { enabledBranch } from './waitlist';

// Describe only the tools available in this chat. Never expose the operator's
// connected accounts or treat a question about a tool as a request to use it.
export const webEnabled = () => process.env.HUGO_WEB_ENABLED === '1' && !!process.env.OPENAI_API_KEY;
export const linksEnabled = () =>
  process.env.HUGO_CONCIERGE === '1' &&
  process.env.HUGO_WEB_AGENT === '1' &&
  process.env.HUGO_WEB_ENABLED === '1' &&
  process.env.HUGO_LINK_CHECKOUT !== '0';

export function browserHelp() {
  return webEnabled()
    ? 'I can check public pages on supported sites. Try “open nuba.ca and find the Kitsilano menu.”'
    : 'My browser’s offline right now. I can still set reminders and keep a checklist here.';
}

export function capabilityAnswer(text: string, direct: boolean, metaDirect = false) {
  if (text.length > 160) return;
  const q = text
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:hey|hi|yo|so|wait)[, ]+/, '')
    .replace(/[.!? ]+$/, '')
    .replace(/,? (?:right|correct|yeah|tho|too)$/, '')
    .replace(/\bu\b/g, 'you');
  const question =
    /^(?:can you|could you|do you|you can|are you able to|you['’]re able to) (?:actually |really )?/;
  const subject = q.replace(question, '');
  const web =
    /^(?:use (?:a |the |your )?(?:computer|browser|computer use)|(?:browse|search|go on|use|access) (?:the )?(?:internet|web))$/;
  if (
    (subject !== q && web.test(subject)) ||
    /^what can you do with (?:a |the |your )?(?:computer|browser)$/.test(q)
  )
    return browserHelp();

  // Match the entire question. "Can you do X for me?" still needs X's handler.
  const general =
    /^what (?:can you (?:actually )?(?:do|help with)|do you do)(?: for (?:me|us)| on (?:my|our) behalf)?$/;
  const action = subject.replace(/ (?:on (?:my |our )?behalf|for (?:me|us))$/, '');
  const agency =
    (action === 'act' && action !== subject) ||
    /^(?:take (?:actions?|care of (?:things|stuff))|do (?:things|stuff|tasks|actions))$/.test(action);
  const booking =
    /^(?:only|just) wait ?lists?$/.test(q) ||
    /^(?:can you|do you|you) (?:only|just) (?:do|handle) wait ?lists?$/.test(q) ||
    /^what (?:else )?can you (?:actually |really )?(?:book(?:(?:\/| or | and )submit)?|submit|reserve)(?: for (?:me|us))?$/.test(
      q,
    );
  if (!booking && !general.test(q) && !(subject !== q && agency)) return;
  const linked = direct && metaDirect && linksEnabled();
  const waitlist = direct && bigWayBranches.some((branch) => enabledBranch(branchURL(branch)));
  if (!linked && !waitlist) {
    if (booking) return 'Booking links are off in this chat. I can still help you plan and set reminders.';
    return webEnabled()
      ? 'Yeah, I can set reminders, keep a checklist and check supported sites. What do you need?'
      : 'I can set reminders and keep a checklist here. My browser’s offline right now. What do you need?';
  }
  const tasks = booking ? [] : ['set reminders'];
  if (linked) tasks.push('book eligible Cal.com appointments');
  if (linked && tableBrowser({ ...process.env, IGBOT_TABLE_BROWSER: 'browserbase' })?.remote)
    tasks.push('reserve tables or schedule haircuts on supported sites');
  else if (!booking && webEnabled()) tasks.push('check supported sites');
  if (
    booking &&
    linked &&
    process.env.HUGO_PUBLISHED_FORMS !== '0' &&
    process.env.HUGO_BROWSER_BOOKING !== '0'
  )
    tasks.push('submit supported signup forms');
  if (waitlist) tasks.push('join Big Way waitlists');
  const followUp = booking && linked ? 'Send me the booking link and a time.' : 'What do you need?';
  return `I can ${new Intl.ListFormat('en').format(tasks)}. ${followUp}`;
}
