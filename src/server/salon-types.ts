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
