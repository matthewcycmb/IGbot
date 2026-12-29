import { privateDetails } from './action-intent';
import { chatVoice } from './chat-voice';
import { suspicious } from './hugo-safety';

// The Order Now links on restaurants.fiveguys.ca/bc and
// restaurants.fiveguys.com/wa use the same ordering portal. Preserve each
// published slug verbatim (including "langely"). No DM text enters a URL.
const portal = 'https://order.fiveguys.com/';
type Location = [RegExp, string, string];
const bcLocations: Location[] = [
  [
    /^(?:port )?coquitlam(?: cent(?:er|re))?$|^poco$|^fremont village$/,
    'Fremont Village, 130-2105 Hawkins St, Port Coquitlam',
    'five-guys-fremont-village/menu',
  ],
  [
    /^(?:downtown )?vancouver$|^robson(?: st(?:reet)?)?$/,
    '635 Robson St, Vancouver',
    'five-guys-robson/menu',
  ],
  [/^west vancouver$|^park royal$/, 'Park Royal, West Vancouver', 'five-guys-park-royal/menu'],
  [/^richmond$|^ironwood$/, 'Ironwood, Richmond', 'five-guys-ironwood/menu'],
  [/^langley$/, 'Langley', 'five-guys-langely/menu'],
  [/^chilliwack$|^eagle landing$/, 'Eagle Landing, Chilliwack', 'five-guys-chilliwack/menu'],
  [/^strawberry hill$/, 'Strawberry Hill, Surrey', 'five-guys-strawberry-hill-surrey/menu'],
  [/^south surrey$|^grandview corners$/, 'Grandview Corners, Surrey', 'five-guys-south-surrey/menu'],
];
const waLocations: Location[] = [
  [/^bellingham$/, '1301 W Bakerview Rd, Bellingham', 'bellingham/menu'],
  [/^northgate$/, 'Northgate, Seattle', 'northgate/menu'],
  [/^westwood village$/, 'Westwood Village, Seattle', 'westwood-burgers-inc/menu/'],
  [/^lake union$|^cloud kitchen$/, '1601 Dexter Ave N, Seattle', 'five-guys-lake-union-burgers/menu'],
];
const questions = {
  city: 'Which city or location?',
  surrey: 'Strawberry Hill or Grandview Corners in Surrey?',
  seattle: 'Northgate, Westwood Village or Lake Union in Seattle?',
};
const command =
  /^(?:(?:hey|hi|yo)[, ]+)?(?:hugo[,! ]+)?(?:(?:can|could|will|would) (?:you|u) )?(?:please |pls )?(?:order|get|grab|buy) (?:(?:me|us) )?/i;
const unsafe =
  /[\p{Cc}\p{Cf}:\/@<>$;]|\b(?:www|maybe|if|unless|or|not|never|don['’]?t|cancel|stop|nvm|instead|already|status|remind\w*|call|pay|paid|card|code|password|address|phone|email|checkout|confirm\w*|allerg\w*|refun\w*|tomorrow|later)\b/iu;

function safe(text: string) {
  return text.length <= 160 && !unsafe.test(text) && !privateDetails(text) && !suspicious(text);
}

// Keep the short item description in the private chat only. Neither
// instruction-like text nor customer details can be a location prompt.
export function menuItem(value: string) {
  return safe(value) &&
    /^[\p{L}0-9][\p{L}\p{M}0-9 '’&,-]{0,65}$/u.test(value) &&
    /\p{L}/u.test(value) &&
    !/\d{3}|\b(?:order|send|ignore|approve|click|visit|from|https?|then|menu|link|book|reserve|waitlist|deliver|delivery)\b/i.test(
      value,
    )
    ? value
    : undefined;
}

const question = (item: string, where: keyof typeof questions) =>
  chatVoice((item ? item + ' from Five Guys, got it. ' : 'Five Guys, got it. ') + questions[where]);

function priorItem(prior: string) {
  const match = /^(.{1,66}) from Five Guys, got it\. /.exec(prior);
  const item = match ? menuItem(match[1]) : '';
  if (
    item !== undefined &&
    (Object.keys(questions) as (keyof typeof questions)[]).some((k) => question(item, k) === prior)
  )
    return item;
}

export function fiveGuysHandoff(text: string, prior?: string, choosingRestaurant = false) {
  if (!safe(text)) return;
  const value = text
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/ +/g, ' ');
  const body = value.replace(command, '');
  let item: string | undefined;
  let area: string;
  if (body !== value || choosingRestaurant) {
    const request = /^(?:(.+?) (?:from|at) )?(?:five|5) ?guys(?:,? (?:in |at |near )?(.+))?$/i.exec(
      body
        .replace(/ (?:for )?(?:pick[ -]?up|take[ -]?out)$/i, '')
        .replace(/^(?:take[ -]?out|pick[ -]?up) (?:from )?/i, ''),
    );
    if (!request) return;
    item = request[1] && !/^(?:pick[ -]?up|take[ -]?out|food)$/i.test(request[1]) ? menuItem(request[1]) : '';
    area = request[2] ?? '';
  } else {
    if (!prior) return;
    item = priorItem(prior);
    area = value.replace(/^(?:in|at|near) /i, '');
  }
  if (item === undefined) return;
  if (!area) return question(item, 'city');
  if (
    !/^(?:[\p{L}][\p{L}, '’-]{0,44}|\d{5})$/u.test(area) ||
    /\b(?:what|why|how|no|hey|yes|yea|ok|thanks|actually|and|book|join|find|want|remind|place|help|check|send|ignore|change)\b/i.test(
      area,
    )
  )
    return;
  const qualified = area.toLowerCase().replace(/ (?:please|pls)$/, '');
  const bc = qualified.replace(/,? (?:bc|british columbia|canada)$/, '');
  const wa = qualified.replace(/,? (?:wa|washington|usa)$/, '');
  if (bc === 'surrey') return question(item, 'surrey');
  if (wa === 'seattle') return question(item, 'seattle');
  const branch =
    bcLocations.find(([place]) => place.test(bc)) ?? waLocations.find(([place]) => place.test(wa));
  const href = branch ? portal + 'location/' + branch[2] : portal;
  const destination = branch ? 'Five Guys at ' + branch[1] : 'Choose your Five Guys location';
  return chatVoice(
    destination +
      '. ' +
      (item ? 'They need you to add ' + item + ' and pay on their site.' : 'Order and pay on their site.') +
      ' Nothing ordered.\n' +
      href,
  );
}
