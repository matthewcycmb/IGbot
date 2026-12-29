import { z } from 'zod';
import { privateDetails } from './action-intent';
import { bookingPageURL } from './booking-page';
import { calLink } from './cal-link';
import { guestRequestURL } from './guest-discovery';
import { multipleBookings, suspicious } from './hugo-safety';
import { linkWindow } from './salon-language';
import { linkedBookingVerb, serviceIntent } from './service-request';

const question = 'Can you send their public booking link? I’ll check openings and ask before booking.';
// Never carry contact fields, arbitrary instructions or an approval into a
// second turn. Resolve relative dates against the original message time.
const intake = z.strictObject({
  kind: z.literal('service-intake'),
  question: z.literal(question),
  service: z.string().refine((s) => serviceIntent('book ' + s)?.label === s),
  when: z.string().max(72),
  requestedAt: z.iso.datetime({ offset: true }),
});
export type ServiceIntake = z.infer<typeof intake> & { delivery?: never };
export function validServiceIntake(d: ServiceIntake) {
  return intake.safeParse(d).success;
}

export function serviceIntake(text: string, now: string, zone: string) {
  const command = text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
  if (
    !linkedBookingVerb.test(command) ||
    /\bus\b/.test(command) ||
    privateDetails(text) ||
    suspicious(text) ||
    multipleBookings(text)
  )
    return;
  const service = serviceIntent(command)?.label;
  const body = command.replace(linkedBookingVerb, '');
  // Never silently discard a provider, budget, other service, or condition.
  if (!service || !(body + ' ').startsWith(service + ' ')) return;
  const when = body.slice(service.length).trim();
  if (when && (when.length > 72 || !linkWindow(when, now, zone))) return;
  const draft: ServiceIntake = { kind: 'service-intake', question, service, when, requestedAt: now };
  if (validServiceIntake(draft)) return { text: question, draft };
}

export function serviceLink(text: string, d: ServiceIntake) {
  const page = bookingPageURL(text);
  if (!page || (text !== page.href && text + '/' !== page.href) || !validServiceIntake(d)) return;
  const url = calLink(page.href) ?? page.href;
  const instruction = ['book', d.service, d.when, url].filter(Boolean).join(' ');
  if (calLink(instruction) !== url && guestRequestURL(instruction) !== url) return;
  return {
    instruction,
    url,
    text: 'I couldn’t verify an opening. Nothing booked. You can check here.\n' + url,
  };
}
