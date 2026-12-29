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
export async function documentHtml(
  url: URL,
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
          Accept: 'text/html',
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
        if (res.statusCode !== 200 || !/^text\/html\b/i.test(res.headers['content-type'] ?? '')) {
          res.destroy();
          return reject(Error());
        }
        const chunks: Buffer[] = [];
        let remaining = publicPage ? 1536 * 1024 : 128 * 1024;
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
