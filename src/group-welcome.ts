// The approval preview and the first Instagram message use the same copy.
export function groupWelcome() {
  return [
    "hey everyone, i'm hugo - your group's personal assistant",
    'i can find dinner spots, help book a table for 4 or remind you before a meetup. bookings need private approval.',
    "just type hugo, reply to me or tag @hugo and i'll respond.",
    "try asking me “hugo, what should we eat tonight?” add your neighbourhood and i'll send you a couple of spots, what i'd order and links to the menus.",
    'anyone can send “hugo stop” to mute me for the group.',
  ].join('\n\n');
}
