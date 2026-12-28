import { bigWayBranches, branchURL, isBranchQuestion } from './big-way';
import { enabledBranch, waitlistBrowser, waitlistEngine } from './waitlist';

type Inspect = typeof import('./snappy-browser').inspectSnappy;
type Preview = { until: number; url: string; result: ReturnType<Inspect> };
const pages = new Map<string, Preview>();
const key = (chat: string, prompt: string) => JSON.stringify([chat, prompt]);

// While the requester chooses a location, the only configured branch can
// be inspected read-only. Never infer their choice or send chat data to it.
export function previewBranch(request: string, answer: string, group: boolean) {
  if (
    group ||
    !isBranchQuestion(answer) ||
    !/^(?:(?:can|could) (?:you|u) )?(?:join (?:the )?big ?way wait ?list|book big ?way)(?: for (?:\d|10))?[.?! ]*$/i.test(
      request.trim(),
    ) ||
    waitlistEngine() !== 'serverless/chromium-v1'
  )
    return;
  const choices = bigWayBranches.filter((b) => enabledBranch(branchURL(b)));
  if (choices.length === 1) return branchURL(choices[0]);
}

// Scoped to this question on this warm instance. Never cache a browser,
// form answer, session, or submission. A different instance rechecks live.
export async function inspectWhileChoosing(chat: string, prompt: string, url: string, inspect?: Inspect) {
  const branch = enabledBranch(url);
  if (!branch) return;
  const id = key(chat, prompt);
  const now = Date.now();
  for (const [k, v] of pages) if (v.until <= now) pages.delete(k);
  if (pages.has(id) || pages.size >= 20) return;
  const result = Promise.resolve().then(async () =>
    (inspect ?? (await waitlistBrowser()).inspectSnappy)(url, branch[1]),
  );
  const item = { url, until: now + 45000, result };
  pages.set(id, item);
  setTimeout(() => {
    if (pages.get(id) === item) pages.delete(id);
  }, 45000).unref();
  try {
    await result;
  } catch {
    if (pages.get(id) === item) pages.delete(id);
  }
}
export function takePreview(chat: string, prompt: string, url: string) {
  const id = key(chat, prompt);
  const item = pages.get(id);
  pages.delete(id);
  if (item && item.url === url && item.until > Date.now() && enabledBranch(url)) return item.result;
}
