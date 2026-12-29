export const hugoWelcome = `hey, i'm hugo 🐶 your ai personal assistant.

i can help you make plans, book appointments and remember stuff.

what can i help with?`;

// The approval preview and the first Instagram message use the same copy.
export function groupWelcome() {
  return [
    hugoWelcome,
    "just type hugo, reply to me or tag @hugo and i'll respond. bookings need private approval.",
    'anyone can send “hugo stop” to mute me for the group.',
  ].join('\n\n');
}
