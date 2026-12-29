import { privateDetails } from './action-intent';
import { chatVoice } from './chat-voice';
import { computerRequest } from './computer-request';
import { browseSite, siteReply } from './computer-web';
import { fiveGuysHandoff, menuItem } from './five-guys';
import { suspicious } from './hugo-safety';
import { mealMeSearch } from './mealme';
import { providerHandoff } from './provider-handoff';

export const takeoutQuestion = chatVoice(
  'Which restaurant, or what food and area? You’ll pay directly with the restaurant.',
);
const prompt =
  /^(?:hey )?(?:hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:please )?(?:order|get|grab) (?:(?:me|us) )?(?:take[ -]?out|pick[ -]?up)(?: (?:from |at )?(.+))?$/i;
const missing =
  'I couldn’t verify a menu. Please order and pay directly with the restaurant. Nothing ordered.';

// Only an exact public cuisine + ZIP or a known public menu leaves this process.
export function takeoutMenu(text: string, prior?: string, browse = browseSite) {
  const fiveGuys = fiveGuysHandoff(text, prior, prior === takeoutQuestion);
  if (fiveGuys) return fiveGuys;
  const value = text.trim().replace(/[.!?]+$/, '');
  const request = prompt.exec(value);
  const order =
    /^(?:hey )?(?:hugo[, ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:please )?(?:order|get|grab) (?:(?:me|us) )?(.+?) (?:from|at) ((?:nuba|white ?spot|donair dude)\b.*)$/i.exec(
      value,
    );
  const item = order && !request ? menuItem(order[1]) : undefined;
  if (!request && !item && prior !== takeoutQuestion) return;
  if (
    value.length > 100 ||
    suspicious(value) ||
    privateDetails(value) ||
    /[:/@<>$]|\b(?:no|cancel|stop|never|don’t|don't|instead|book|reserve|remind|waitlist|delivery|pay|card|password|code|call)\b/i.test(
      value,
    )
  )
    return;
  const detail = request ? request[1] : item && order ? order[2] : value;
  if (!detail) return takeoutQuestion;
  const approved = providerHandoff('order takeout from ' + detail);
  if (approved) return approved;
  const cuisine = /^([a-z]+)(?: in| near|,)? (\d{5})$/i.exec(detail);
  if (cuisine) return mealMeSearch('find ' + cuisine[1] + ' for pickup in ' + cuisine[2]) ?? missing;
  const place =
    /^(?:from )?(nuba|white ?spot|donair dude)(?:,? (?:in )?(kitsilano|yaletown|gastown|mount pleasant))?$/i.exec(
      detail,
    );
  if (!place || (place[2] && place[1].toLowerCase() !== 'nuba')) return request ? missing : undefined;
  const task = computerRequest('find ' + (place[2] ? place[2] + ' ' : '') + 'menu on ' + place[1]);
  if (!task || typeof task === 'string' || task.needsApproval || task.desktop) return missing;
  return {
    async search() {
      if (process.env.NODE_TEST_CONTEXT && browse === browseSite) return missing;
      const page = await browse(task).catch(() => undefined);
      if (!page || !/\bmenu\b/i.test(page.label) || new URL(page.href).origin !== 'https://' + task.host)
        return missing;
      const instructions = 'Order and pay directly with the restaurant. Nothing ordered.';
      if (item) return 'Check the menu for ' + item + '. ' + instructions + '\n' + page.href;
      return siteReply(page) + '\n' + instructions;
    },
  };
}
