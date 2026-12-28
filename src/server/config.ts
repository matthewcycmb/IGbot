import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export type Scope = 'off' | 'pilot' | 'groups' | 'inbox' | 'bot';
export function scope(): Scope {
  const mode = process.env.APPROVED_SCOPE;
  return mode === 'pilot' || mode === 'groups' || mode === 'inbox' || mode === 'bot' ? mode : 'off';
}
export function botHandle(saved?: string | null) {
  if (scope() !== 'bot') return;
  // The dedicated deployment pins one account. A username saved at link time
  // can outlive a rename. Local installations still choose a handle at setup.
  const deployed = process.env.BOT_HANDLE;
  const configured = process.env.HUGO_CLOUD === '1' ? (deployed ?? saved) : (saved ?? deployed);
  const handle = (configured ?? 'igbot').trim().replace(/^@/, '').toLowerCase();
  if (/^[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/.test(handle) && !handle.includes('..')) return handle;
}
export function directMessages() {
  return scope() === 'bot' && process.env.IGBOT_DIRECT_MESSAGES === '1';
}
export function origin() {
  return process.env.APP_ORIGIN?.replace(/\/$/, '') || 'http://localhost:3000';
}
export function localGroupPilot() {
  return scope() === 'bot' && origin() === 'http://127.0.0.1:3375' && process.env.BOT_LOCAL_RELAY === '1';
}
export function isInstalled() {
  return Boolean(
    process.env.DATABASE_URL &&
    (process.env.APP_SECRET?.length ?? 0) >= 32 &&
    (process.env.PILOT_INVITE?.length ?? 0) >= 32 &&
    process.env.PILOT_INVITE !== process.env.APP_SECRET,
  );
}
export function ready() {
  return Boolean(
    isInstalled() &&
    scope() !== 'off' &&
    (scope() !== 'bot' || botHandle()) &&
    (localGroupPilot() || /^https:\/\/[^/]+$/.test(origin())) &&
    process.env.UNIPILE_API_KEY &&
    process.env.UNIPILE_WEBHOOK_SECRET,
  );
}
export function token() {
  return randomBytes(32).toString('base64url');
}
export function equal(a: string, b: string) {
  const hash = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(hash(a), hash(b));
}
function secret(purpose: string) {
  const key = process.env.APP_SECRET;
  if (!key || key.length < 32) throw Error('Missing APP_SECRET');
  return createHmac('sha256', key).update(purpose).digest();
}
export function mac(purpose: string, data: string) {
  return createHmac('sha256', secret(purpose)).update(data).digest('base64url');
}
// The database holds only short-lived encrypted message context. Bind the
// ciphertext to its chat so it cannot be moved across conversations.
export function seal(chat: string, data: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secret('context'), iv);
  cipher.setAAD(Buffer.from(chat));
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export function open<T>(chat: string, value: Buffer): T {
  const cipher = createDecipheriv('aes-256-gcm', secret('context'), value.subarray(0, 12));
  cipher.setAAD(Buffer.from(chat));
  cipher.setAuthTag(value.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString('utf8'));
}
export class PublicError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
