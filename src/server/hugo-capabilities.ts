import { bigWayBranches, branchURL } from './big-way';
import { enabledBranch } from './waitlist';

// Describe only the tools available in this chat. Never expose the operator's
// connected accounts or treat a question about a tool as a request to use it.
export const webEnabled = () => process.env.HUGO_WEB_ENABLED === '1' && !!process.env.OPENAI_API_KEY;

export function browserHelp() {
  return webEnabled()
    ? 'I can check public pages on supported sites. Try “open nuba.ca and find the Kitsilano menu.”'
    : 'My browser’s offline right now. I can still set reminders and keep a checklist here.';
}

export function capabilityAnswer(text: string, direct: boolean) {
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
  if (!general.test(q) && !(subject !== q && agency)) return;
  if (!webEnabled())
    return 'I can set reminders and keep a checklist here. My browser’s offline right now. What do you need?';
  const waitlist = direct && bigWayBranches.some((branch) => enabledBranch(branchURL(branch)));
  return waitlist
    ? 'Yeah, I can set reminders, check supported sites and help you join a Big Way waitlist. What do you need?'
    : 'Yeah, I can set reminders, keep a checklist and check supported sites. What do you need?';
}
