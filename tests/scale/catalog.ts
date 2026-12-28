import { invitation } from './invitations';
import { venue } from './venues';
import { revision } from './revisions';
import { restraint, interaction } from './safety';

export const families = [
  ['Invitations', 25_000, invitation],
  ['Meeting places', 20_000, venue],
  ['Plan changes', 20_000, revision],
  ['When to stay quiet', 20_000, restraint],
  ['Groups and reactions', 15_000, interaction],
] as const;

export const total = families.reduce((n, [, count]) => n + count, 0);

export function scenarioAt(index: number) {
  if (!Number.isSafeInteger(index) || index < 0) throw Error('Invalid case index');
  for (const [group, count, generate] of families) {
    if (index < count) return { group, spec: generate(index) };
    index -= count;
  }
  throw Error('Invalid case index');
}

export function canonical(turns: { text: string }[]) {
  return turns
    .map((t) => t.text)
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
