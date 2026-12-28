import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type Stats } from 'node:fs';
import { isAbsolute } from 'node:path';
import { parseEnv } from 'node:util';

const fields = [
  'COMPOSIO_API_KEY',
  'IGBOT_COMPOSIO_USER_ID',
  'IGBOT_COMPOSIO_ACTIONS',
  'IGBOT_GMAIL_ACCOUNT_ID',
  'IGBOT_GOOGLECALENDAR_ACCOUNT_ID',
  'IGBOT_GOOGLETASKS_ACCOUNT_ID',
] as const;
type Settings = Record<string, string | undefined>;

function select(source: Settings): Settings {
  return Object.fromEntries(fields.filter((k) => source[k] !== undefined).map((k) => [k, source[k]]));
}

function privateFile(info: Stats) {
  return (
    info.isFile() &&
    info.uid === process.getuid?.() &&
    (info.mode & 0o7777) === 0o600 &&
    info.nlink === 1 &&
    info.size > 0 &&
    info.size <= 128 * 1024
  );
}

// On the Mac, read one complete private snapshot per decision. Setup replaces
// this file atomically. Never fall back to a launch-time key on error or unlink.
export function connectorEnv(): Settings {
  const path = process.env.IGBOT_CONNECTOR_FILE;
  if (path === undefined) return select(process.env);
  if (!isAbsolute(path)) return {};
  try {
    const before = lstatSync(path);
    if (!privateFile(before)) return {};
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const matches = (s: Stats) =>
        privateFile(s) &&
        s.ino === before.ino &&
        s.dev === before.dev &&
        s.size === before.size &&
        s.ctimeMs === before.ctimeMs;
      if (!matches(fstatSync(fd))) return {};
      const bytes = Buffer.alloc(before.size + 1);
      if (readSync(fd, bytes, 0, bytes.length, 0) !== before.size || !matches(lstatSync(path))) return {};
      const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, before.size));
      if (raw.includes('\0')) return {};
      return select(parseEnv(raw));
    } finally {
      closeSync(fd);
    }
  } catch {
    return {};
  }
}
