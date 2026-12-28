// The webhook normalizes emoji selectors. Snapshot callers may retain them.
export function isConfirmReaction(value: string) {
  return value === '❤' || value === '❤️';
}

export function signoff(organizer: string) {
  const name = organizer
    .trim()
    .split(/\s+/)[0]
    ?.match(/^[\p{L}\p{M}'’-]{1,30}$/u)?.[0];
  return name ? `- ${name.toLowerCase()}'s personal assistant` : '- personal assistant';
}

// The controls and the worker use the same plain-text rendering.
export const styles = [
  'Just checking',
  'Quick question',
  'Pencil it in',
  'The short one',
  'Final details',
] as const;
export function formatPrompt(
  { title, day, time, location }: { title: string; day: string; time: string; location?: string },
  organizer: string,
  style: number,
) {
  const where = location ? '\nat ' + location : '';
  const lines = [
    `so just to confirm:\n\n${title} on ${day} at ${time}${where}?`,
    `does ${day} at ${time} work for ${title}${where}?`,
    `should i pencil this in?\n\n${title} · ${day} · ${time}${where}`,
    `${title} · ${day} · ${time}${where}\n\nsound good?`,
    `can i lock in ${title} for ${day} at ${time}${where}?`,
  ];
  return `${lines[style - 1] ?? lines[0]}\n\n❤️ to confirm\n${signoff(organizer)}`;
}
