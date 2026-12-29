import { createHash } from 'node:crypto';
import type { GetMessageAttachmentData } from '@unipile/sdk';
import { z } from 'zod';

const maxBytes = 4 * 1024 * 1024;
const maxSeconds = 120;
const transcript = z
  .union([z.string(), z.object({ text: z.string() }).transform((v) => v.text)])
  .nullish()
  .catch(undefined);
const noteSchema = z.object({
  type: z.literal('audio'),
  voice_note: z.literal(true),
  id: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\s\x00-\x1f]+$/)
    .refine((s) => s !== '.' && s !== '..'),
  file_size: z.number().int().nonnegative().nullish(),
  duration: z.number().nonnegative().nullish(),
  is_unavailable: z.boolean().optional(),
  transcript,
  transcription: transcript,
});
const voiceMessage = z.object({
  attachments: z.tuple([noteSchema]),
  transcript,
  transcription: transcript,
  text: z.string().nullish(),
});

export type VoiceNote = { id: string; transcript?: string; unavailable?: true };

// Webhooks and GET /messages can include different transcript fields. Use
// only the stable attachment identity for routing, deduplication and pins.
// Attachment URLs, waveform and inline data never enter our event queue.
export const voiceMarker = (id: string) => '[voice:' + createHash('sha256').update(id).digest('hex') + ']';

const clean = (value?: string | null) => {
  const text = value?.trim();
  return text && text.length <= 4096 && !/[\x00-\x08\x0b-\x1f]/.test(text) ? text : undefined;
};

export function parseVoice(raw: unknown): VoiceNote | undefined {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('attachments' in raw) ||
    !Array.isArray(raw.attachments) ||
    raw.attachments.length !== 1
  )
    return;
  const { data } = voiceMessage.safeParse(raw);
  if (!data) return;
  const [note] = data.attachments;
  const caption =
    /^\[?(?:(?:sent|shared) (?:a )?)?(?:voice (?:message|note)|audio(?: message)?)\]?[.]?$/i.test(
      data.text?.trim() ?? '',
    )
      ? undefined
      : data.text;
  const text = [note.transcript, note.transcription, data.transcript, data.transcription, caption]
    .map(clean)
    .find(Boolean);
  if (text) return { id: note.id, transcript: text };
  if (note.is_unavailable || (note.duration ?? 0) > maxSeconds || (note.file_size ?? 0) > maxBytes)
    return { id: note.id, unavailable: true };
  return { id: note.id };
}

// Name the upload from the audio bytes, never a sender-provided file name,
// URL or MIME type. An MP4/M4A container can carry AAC.
function format(bytes: Buffer) {
  if (bytes.length < 12) return;
  const code = bytes.toString('ascii', 0, 4);
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return ['m4a', 'audio/mp4'];
  if (code === 'OggS') return ['ogg', 'audio/ogg'];
  if (code === 'fLaC') return ['flac', 'audio/flac'];
  if (code === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return ['wav', 'audio/wav'];
  if (bytes.readUInt32BE() === 0x1a45dfa3) return ['webm', 'audio/webm'];
  if (code.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2))
    return ['mp3', 'audio/mpeg'];
}

async function boundedAudio(response: Response) {
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (
    !response.ok ||
    !response.body ||
    (type && !type.startsWith('audio/') && type !== 'application/octet-stream' && type !== 'video/mp4') ||
    Number(response.headers.get('content-length')) > maxBytes
  ) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      return;
    }
    parts.push(value);
  }
  const bytes = Buffer.concat(parts, total);
  const audio = format(bytes);
  if (!audio) return;
  return new File([new Uint8Array(bytes)], 'voice.' + audio[0], { type: audio[1] });
}

// Called only for a fresh, approved, incoming note. Download by canonical
// IDs through Unipile's authenticated API. Never follow an external redirect.
export async function transcribeAttachment(
  apiKey: string,
  path: GetMessageAttachmentData['path'],
  segment: (value: string) => string,
  getAttachment: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const key = process.env.OPENAI_API_KEY;
  if (!key || process.env.APPROVED_SCOPE !== 'bot') return;
  try {
    const url =
      'https://api.unipile.com/v2/' +
      segment(path.account_id) +
      '/chats/' +
      segment(path.chat_id) +
      '/messages/' +
      segment(path.message_id) +
      '/attachments/' +
      segment(path.attachment_id);
    const audio = await boundedAudio(
      await getAttachment(url, {
        headers: { 'X-API-KEY': apiKey },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
      }),
    );
    if (!audio) return;
    const { default: OpenAI } = await import('openai');
    const { modelFetch } = await import('../server/model-capacity');
    const client = new OpenAI({ fetch: modelFetch('openai'), apiKey: key, maxRetries: 0, timeout: 12000 });
    const result = await client.audio.transcriptions.create({
      model: 'gpt-transcribe',
      file: audio,
      response_format: 'json',
    });
    return clean(result.text);
  } catch {
    // Error strings can contain credentials, URLs, or transcripts.
    return;
  }
}
