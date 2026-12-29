import type { SalonWindow } from './salon-types';

export type AgentRequest = {
  url: string; // exact HTTPS entry
  prefix: string; // allowed absolute pathname prefix, ends in /
  name: string; // merchant
  area: string;
  durationMinutes?: number;
  service: string; // e.g. haircut or table
  timeZone: string;
  currency: 'CAD' | 'USD';
  window: SalonWindow;
  party?: number;
};
export type AgentSelection = {
  start: string; // UTC ISO
  priceCents: number; // zero if explicitly free or a no-fee table
  staff?: string;
};
export type AgentDecide = (goal: 'booking' | 'availability', labels: string[]) => Promise<number | undefined>; // index is zero-based
export type AgentForm = {
  fields: ('name' | 'phone' | 'email')[];
  fingerprint: string;
  action: string;
};
export type AgentContact = { name: string; phone?: string; email?: string };
export type AgentPost = (url: URL, body: string) => Promise<string>; // successful HTML, throw on uncertain
