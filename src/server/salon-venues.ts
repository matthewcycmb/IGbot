import { z } from 'zod';
import { validFormURL } from './request-form';
import type { SalonVenue } from './salon-types';

const label = z
  .string()
  .min(2)
  .max(70)
  .regex(/^[\p{L}\d][\p{L}\p{M}\d &'’.-]+$/u);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const settings = z
  .array(
    z.strictObject({
      id,
      name: label,
      area: label,
      url: z.string().refine((value) => validFormURL(value) && new URL(value).pathname !== '/'),
      timeZone: z
        .string()
        .max(64)
        .refine((zone) => {
          try {
            new Intl.DateTimeFormat('en', { timeZone: zone });
            return true;
          } catch {
            return false;
          }
        }),
      currency: z.enum(['CAD', 'USD']),
      durationMinutes: z.int().min(5).max(240),
      square: z
        .strictObject({
          locationId: id,
          serviceVariationId: id,
          teamMemberId: id,
          noDeposit: z.literal(true),
        })
        .optional(),
    }),
  )
  .max(100);

// The booking destination is controlled by the operator, never by model output,
// user-provided links, or redirects. Reject mixed / ambiguous configurations.
export function salonVenues(): SalonVenue[] {
  if (process.env.HUGO_WEB_ENABLED !== '1' || !process.env.HUGO_SALON_VENUES) return [];
  try {
    const venues = settings.parse(JSON.parse(process.env.HUGO_SALON_VENUES));
    if (
      new Set(venues.map((v) => v.id)).size !== venues.length ||
      new Set(venues.map((v) => v.url)).size !== venues.length
    )
      return [];
    return venues;
  } catch {
    return [];
  }
}
