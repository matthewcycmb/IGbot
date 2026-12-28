import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes as Tree } from 'parse5';

const omitted = new Set([
  'script',
  'style',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'noscript',
  'form',
  'textarea',
  'select',
  'button',
  'math',
  'canvas',
  'video',
  'audio',
  'xmp',
  'plaintext',
]);
const factTags = new Set(['h2', 'h3', 'h4', 'p', 'li', 'dt', 'dd', 'th', 'td', 'address', 'time']);

// Serverless HTML extraction. parse5 creates inert nodes and cannot navigate,
// run JavaScript, load assets or submit forms. Ignore even a document's base
// element. The caller resolves every link against the original checked URL.
export function cloudDocument(source: string) {
  if (Buffer.byteLength(source) > 1536 * 1024) throw Error('Unavailable public document');
  // Reject pathological input before allocating a node for every empty tag.
  let tags = 0;
  for (let i = source.indexOf('<'); i !== -1; i = source.indexOf('<', i + 1)) {
    if (++tags > 50000) throw Error('Unavailable public document');
  }
  let depth = 0;
  let nodes = 0;
  const doc = parse(source, {
    scriptingEnabled: false,
    treeAdapter: {
      ...defaultTreeAdapter,
      onItemPush() {
        if (++depth > 256) throw Error('Unavailable public document');
      },
      onItemPop() {
        depth--;
      },
    },
  });
  const links: { label: string; href: string }[] = [];
  const facts: string[] = [];
  let heading: string | undefined;
  let title: string | undefined;
  let excerpt = '';
  function text(node: Tree.ChildNode, level: number): string {
    if (++nodes > 50000 || level > 256) throw Error('Unavailable public document');
    if ('value' in node) return node.value.replace(/^\s+/, ' ').slice(0, 640);
    if (!('tagName' in node)) return '';
    const tag = node.tagName;
    const attr = (name: string) => node.attrs.find((a) => !a.namespace && a.name === name)?.value;
    if (
      omitted.has(tag) ||
      attr('hidden') !== undefined ||
      attr('inert') !== undefined ||
      attr('aria-hidden')?.trim().toLowerCase() === 'true' ||
      /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\s|!|;|$))/i.test(attr('style') ?? '')
    )
      return '';
    let body = '';
    for (const child of node.childNodes) {
      const chunk = text(child, level + 1);
      if (body.length < 640) body = (body + chunk).replace(/^\s+/, ' ').slice(0, 640);
    }
    if (tag === 'body') excerpt = body.trim().slice(0, 180);
    if (tag === 'title') title ??= body.trim().slice(0, 160);
    if (tag === 'h1') heading ??= body.trim().slice(0, 160);
    if (factTags.has(tag) && facts.length < 650) facts.push(body.slice(0, 320));
    if (tag === 'a' && links.length < 600) {
      const href = attr('href');
      if (href !== undefined)
        links.push({
          label: (body.trim() || attr('aria-label') || attr('title') || '').slice(0, 140),
          href: href.length <= 600 ? href : '',
        });
    }
    return body;
  }
  for (const node of doc.childNodes) text(node, 1);
  return { links, facts, heading: heading ?? '', title: title ?? '', excerpt };
}
