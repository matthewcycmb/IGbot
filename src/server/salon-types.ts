export type SalonVenue = {
  id: string;
  name: string;
  area: string;
  url: string;
  timeZone: string;
  currency: 'CAD' | 'USD';
  durationMinutes: number;
  square?: { locationId: string; serviceVariationId: string; teamMemberId: string; noDeposit: true };
};
export type SalonSlot = { id: string; start: string; priceCents: number };
export type SalonWindow = { from: string; until: string };
export type SalonContact = { name: string; phone: string };
export type SalonReceipt =
  { status: 'confirmed'; reference: string } | { status: 'unavailable' | 'uncertain' | 'failed' };

// Require an actual provider reference, including at the last gate before
// notifying the requester or adding an event. Status labels aren't IDs.
export function bookingReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[\w-]{1,64}$/.test(value) &&
    /[a-z0-9]/i.test(value) &&
    !/^(?:tbd|tbc|pending|none|null|undefined|unknown|n-?a|waiting|unconfirmed|cancelled|canceled|failed|error|0+)$/.test(
      value.toLowerCase(),
    )
  );
}
