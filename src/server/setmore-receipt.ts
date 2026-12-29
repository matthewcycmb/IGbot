import { localZone } from '../zone';
import { bookingReference } from './salon-types';
import type { SalonSlot } from './salon-types';

// The browser provides visible receipt text from the approved shop. Match the
// date and time together. Checking either in isolation can match another slot.
function matchesSlot(text: string, slot: SalonSlot) {
  const start = new Date(slot.start);
  if (!Number.isFinite(+start) || +start % 60000 !== 0) return false;
  const timeZone = localZone('America/Vancouver', slot.start);
  const clock = start
    .toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(/\s+/g, ' ');
  const expected = ['en-GB', 'en-US'].map((locale) =>
    start
      .toLocaleDateString(locale, {
        timeZone,
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
      .replaceAll(',', ''),
  );
  const stamp = new RegExp('\\b(?:' + expected.join('|') + ') (?:at )?0?' + clock + '\\b', 'i');
  const when = text.replace(/, /g, ' ');
  if (!stamp.test(when)) return false;
  return !/\b(?:\d{1,2}:\d{2}|\d{1,2} ?[ap]m|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|utc|gmt|[ecm][ds]?t|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(
    when.replace(stamp, ' '),
  );
}

// A receipt need not repeat the price. Reject extra amounts, currencies and
// malformed prices rather than ignoring those we can't compare to the quote.
function matchesPrice(text: string, cents: number) {
  if (!Number.isSafeInteger(cents) || cents <= 0) return false;
  let matched = true;
  const rest = text.replace(
    /(?<![\w+-])(?:(?:CA|CAD) ?)?\$ ?(\d{1,3}(?:\.\d{2})?)(?![.,]\d|\w)(?: CAD\b)?|(?<![\w.,+-])(\d{1,3}(?:\.\d{2})?) CAD\b/gi,
    (_, prefix, suffix) => {
      if (Math.round(Number(prefix ?? suffix) * 100) !== cents) matched = false;
      return ' ';
    },
  );
  return (
    matched && !/\p{Sc}|\b(?:usd|eur|gbp|cad|dollars?)\b|\b(?:price|total(?: to pay)?)\s*:?\s*\d/iu.test(rest)
  );
}

/** A successful click, a time picker and a customer ID give no booking proof.
 * Return only the booking reference, never a contact, a link or page prose. */
export function verifySetmoreReceipt(text: string, slot: SalonSlot): string | undefined {
  if (!text || text.length > 12000) return;
  const copy = text
    .normalize('NFKC')
    .replace(/[\s\u200b]+/g, ' ')
    .trim();
  if (
    !/\b(?:(?:booking|appointment) (?:is |has been )?(?:successfully )?(?:confirmed|booked)|you['’]re (?:all )?booked)\b(?!\s*\?)/i.test(
      copy,
    ) ||
    /\b(?:not|no|cannot|couldn['’]t|unconfirmed|unsuccessful|pending|failed|failure|error|declined|wait[ -]?list\w*|awaiting|tentative|cancel(?:l?ed|lation requested)|unavailable|rescheduled|void|expired|on hold|action required|(?:payment|deposit|verification|approval) (?:required|due)|requires? (?:payment|approval|verification)|subject to|provisional|(?:confirmed|booked) (?:only )?(?:if|after|once|when|upon))\b/i.test(
      copy,
    )
  )
    return;
  const labels = /\b(?:booking|appointment) (?:id|reference|number)\b/gi;
  if (copy.match(labels)?.length !== 1) return;
  const reference =
    /\b(?:booking|appointment) (?:id|reference|number)\b\s*:?\s*#?([a-z0-9][a-z0-9_-]{2,63})(?=\.?(?:\s|$))/i.exec(
      copy,
    );
  if (!reference || !bookingReference(reference[1]) || !/\d/.test(reference[1])) return;
  const details = copy.replace(reference[0], ' ');
  if (
    !/\b100 stars barber shop & salon\b/i.test(details) ||
    !/\bCoquitlam\b/i.test(details) ||
    (/#\d+-\d+/.test(details) && !/#403-100 schoolhouse st(?:reet)?\b/i.test(details)) ||
    !/\bhair ?cut with Alex\b(?! (?:or |and |[a-z]\.))/i.test(details) ||
    details.match(/\bwith [\p{L}]+/giu)?.length !== 1
  )
    return;
  if (matchesSlot(details, slot) && matchesPrice(details, slot.priceCents)) return reference[1];
}
