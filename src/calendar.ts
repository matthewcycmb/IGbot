import { createHash } from 'node:crypto';

export interface CalendarEntry {
  id: string;
  revision: number;
  title: string;
  startsAt: string;
  reminderAt: string | null;
  status: 'confirmed' | 'reconfirmed' | 'cancelled' | 'unavailable';
  checkInText: string;
}

function calendarText(value: string) {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\r\n|[\r\n]/g, '\\n');
}

function utc(date: Date) {
  return date.toISOString().replace(/[-:]|\.\d{3}/g, '');
}

// RFC 5545 §3.1 counts UTF-8 bytes, including the space on continuation lines.
function fold(line: string) {
  let length = 0;
  let result = '';
  for (const character of line) {
    const bytes = Buffer.byteLength(character);
    if (length + bytes > 75) {
      result += '\r\n ';
      length = 1;
    }
    result += character;
    length += bytes;
  }
  return result;
}

// A one-off private import, separate from the organizer's calendar feed.
// DTSTART is the reminder instant itself. Don't apply a second lead time.
export function createReminderCalendar(identity: string, task: string, due: Date, now: Date) {
  const title = calendarText(task || 'Hugo reminder');
  const uid = createHash('sha256').update(identity).digest('base64url');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Hugo//Private reminder//EN',
    'BEGIN:VEVENT',
    'UID:' + uid + '@hugo',
    'DTSTAMP:' + utc(now),
    'DTSTART:' + utc(due),
    'DURATION:PT1M',
    'CLASS:PRIVATE',
    'TRANSP:TRANSPARENT',
    'SUMMARY:' + title,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'TRIGGER:PT0S',
    'DESCRIPTION:' + title,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function createCalendar(
  entries: CalendarEntry[],
  now: Date,
  mode: 'private' | 'google' = 'private',
): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'PRODID:-//IGbot//Private plans//EN',
    'X-WR-CALNAME:IGbot plans',
  ];
  for (const entry of entries) {
    // Keep one opaque identity across reschedules and cancellations.
    const uid = createHash('sha256').update(entry.id).digest('base64url');
    const cancelled = entry.status === 'cancelled';
    const start = new Date(entry.startsAt);
    const reminder = entry.reminderAt && new Date(entry.reminderAt);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}@igbot`,
      `SEQUENCE:${entry.revision}`,
      `DTSTAMP:${utc(now)}`,
      `DTSTART:${utc(start)}`,
      `DTEND:${utc(new Date(start.getTime() + 3600000))}`,
      // Google hides PRIVATE entries as "Busy" for subscribers. Its separate
      // title-only feed inherits the calendar's visibility and has no notes.
      ...(mode === 'private' ? ['CLASS:PRIVATE'] : []),
      'TRANSP:OPAQUE',
      `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
      `SUMMARY:${cancelled ? 'Cancelled plan' : calendarText(entry.title)}`,
    );
    if (
      mode === 'private' &&
      !cancelled &&
      entry.status !== 'reconfirmed' &&
      reminder &&
      reminder < start &&
      now < start
    ) {
      const note =
        entry.status === 'unavailable'
          ? 'The automatic check-in was unavailable. Check the chat before sending.'
          : "If your assistant hasn't checked in, copy this into Instagram.";
      lines.push(
        `DESCRIPTION:${calendarText(note + '\n\n' + entry.checkInText)}`,
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `TRIGGER;VALUE=DATE-TIME:${utc(reminder)}`,
        "DESCRIPTION:Check tomorrow's plan in Instagram.",
        'END:VALARM',
      );
    }
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
