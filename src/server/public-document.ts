import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIPv4 } from 'node:net';

const restricted = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [network, bits] = range.split('/');
  restricted.addSubnet(network, Number(bits));
}

// Pin DNS per request and keep normal hostname/TLS checks. No browser network,
// credentials, cookies, redirects, retries or third-party page dependencies.
export type Approval = { expires: number; dispatched: boolean };
export function documentHtml(
  url: URL,
  post?: { body: string; id: string; approval: Approval },
  publicPage?: AbortSignal,
  onPublicLimit?: (retryAfter?: string) => Promise<void>,
) {
  return readDocument(url, 'html', post, publicPage, onPublicLimit);
}

// Read-only catalog metadata. A generated cart link is never a read target.
export async function storefrontJson(
  url: URL,
  signal: AbortSignal,
  onLimit: (retryAfter?: string) => Promise<void>,
): Promise<unknown> {
  if (
    url.search ||
    url.hash ||
    !/^\/(?:products\/[a-z0-9_-]{1,120}\.js|\.well-known\/ucp)$/.test(url.pathname)
  )
    throw Error('Invalid catalog document');
  return JSON.parse(await readDocument(url, 'json', undefined, signal, onLimit));
}

// Only the isolated booking runner calls this after verifying the page's
// origin and path. It cannot carry credentials, request headers or writes.
export async function publicBookingAsset(
  url: URL,
  kind: 'js' | 'css' | 'json',
  signal: AbortSignal,
  onLimit: (retryAfter?: string) => Promise<void>,
) {
  const raw = await readDocument(url, kind, undefined, signal, onLimit);
  if (kind === 'json') JSON.parse(raw);
  return raw;
}

async function readDocument(
  url: URL,
  format: 'html' | 'json' | 'js' | 'css',
  post?: { body: string; id: string; approval: Approval },
  publicPage?: AbortSignal,
  onPublicLimit?: (retryAfter?: string) => Promise<void>,
) {
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    publicPage?.aborted ||
    (post && publicPage)
  )
    throw Error('Invalid document');

  const addresses = await new Resolver({ timeout: 2000, tries: 1 }).resolve4(url.hostname);
  if (!addresses.length || addresses.some((ip) => !isIPv4(ip) || restricted.check(ip))) throw Error();
  if (post) {
    if (post.approval.dispatched || Date.now() >= post.approval.expires) throw Error();
    post.approval.dispatched = true;
  }
  return new Promise<string>((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: post ? 'POST' : 'GET',
        headers: {
          Accept: format === 'json' ? 'application/json' : 'text/html',
          ...(publicPage && { 'User-Agent': 'Hugo/1.0' }),
          ...(post && { 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': post.id }),
        },
        signal: publicPage
          ? AbortSignal.any([publicPage, AbortSignal.timeout(5000)])
          : AbortSignal.timeout(6000),
        agent: false,
        family: 4,
        lookup: (_host, _options, done) => done(null, addresses[0], 4),
      },
      (res) => {
        if (publicPage && onPublicLimit && res.statusCode === 429) {
          res.destroy();
          void onPublicLimit(res.headers['retry-after']).then(() => reject(Error()), reject);
          return;
        }
        // Shopify's Ajax product endpoint can label JSON as JavaScript.
        // Only that path gets the extra media type. Always use JSON.parse.
        const type =
          format === 'js'
            ? /^(?:application|text)\/javascript(?:\s*;|$)/i
            : format === 'css'
              ? /^text\/css(?:\s*;|$)/i
              : format === 'html'
                ? /^text\/html\b/i
                : url.pathname.endsWith('.js')
                  ? /^(?:application\/json|(?:application|text)\/javascript)(?:\s*;|$)/i
                  : /^application\/json(?:\s*;|$)/i;
        if (res.statusCode !== 200 || !type.test(res.headers['content-type'] ?? '')) {
          res.destroy();
          return reject(Error());
        }
        const chunks: Buffer[] = [];
        let remaining = format !== 'json' && publicPage ? 1536 * 1024 : 128 * 1024;
        res
          .on('error', reject)
          .on('data', (chunk: Buffer) => {
            remaining -= chunk.length;
            if (remaining < 0) res.destroy(Error());
            else chunks.push(chunk);
          })
          .on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      },
    );
    req.on('error', reject).end(post?.body);
  });
}
