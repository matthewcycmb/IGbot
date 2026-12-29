import { browserbase, Stagehand, type StagehandBrowser } from '@browserbasehq/stagehand';
import { eligible, menu, type Goal } from './web-agent-browser-use';

const intent: Record<Goal, string> = {
  booking: 'open the public booking page',
  availability: 'see available times or openings',
  cancellation: 'read the cancellation policy',
};

async function choose(options: string[], goal: Goal, apiKey: string, signal: AbortSignal) {
  let browser: StagehandBrowser | undefined;
  let stagehand: Stagehand | undefined;
  const abort = () => {
    void browser?.close().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    browser = await browserbase.launch({
      apiKey,
      projectId: process.env.BROWSERBASE_PROJECT_ID || undefined,
      clientOptions: { timeout: 5000, maxRetries: 0 },
      api_timeout: 60,
      proxies: false,
      keepAlive: false,
      browserSettings: {
        allowedDomains: ['menu.invalid'],
        recordSession: false,
        logSession: false,
        solveCaptchas: false,
        verified: false,
      },
    });
    signal.throwIfAborted();
    // Omit model and provider credentials to use Browserbase Model Gateway.
    stagehand = await Stagehand.create({
      browser,
      logging: { level: 'off' },
      selfHeal: false,
      cache: false,
    });
    signal.throwIfAborted();
    const page = await browser.context.newPage('about:blank');
    if ((await page.url()) !== 'about:blank') return;
    // No merchant page, user-provided markup, destination, or form exists in this tab.
    await page.evaluate((labels) => {
      const policy = document.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy';
      policy.content = "default-src 'none'; form-action 'none'; base-uri 'none'";
      document.head.replaceChildren(policy);
      document.body.replaceChildren();
      for (const [index, label] of labels.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', () => {
          document.body.dataset.selected = String(index);
        });
        document.body.append(button);
      }
    }, options);
    signal.throwIfAborted();
    const { data } = await stagehand.observe(
      'Find the single button to ' +
        intent[goal] +
        '. Return only one click action. Return none if uncertain.',
      { page, timeout: 5500 },
    );
    if (data.length !== 1) return;
    const action = data[0];
    if (action.method !== 'click' || action.arguments?.length) return;
    // Resolve only a direct child of our own known DOM. Never replay model
    // text, selector expressions or extra actions against a real site.
    const match = /^(?:xpath=)?\/html(?:\[1\])?\/body(?:\[1\])?\/button(?:\[([1-9]\d?)\])?$/.exec(
      action.selector,
    );
    if (!match || (!match[1] && options.length !== 1)) return;
    const index = Number(match[1] ?? '1') - 1;
    if (index >= options.length || !eligible(options[index], goal) || (await page.url()) !== 'about:blank')
      return;
    signal.throwIfAborted();
    const click = await stagehand.act(
      {
        selector: 'xpath=/html/body/button[' + (index + 1) + ']',
        description: 'Select navigation option',
        method: 'click',
        arguments: [],
      },
      { page, timeout: 2000 },
    );
    if (!click.data.success || (await page.url()) !== 'about:blank') return;
    const selected = await page.evaluate(() => document.body.dataset.selected);
    if (!signal.aborted && selected === String(index)) return index;
  } finally {
    signal.removeEventListener('abort', abort);
    try {
      await stagehand?.close();
    } finally {
      await browser?.close();
    }
  }
}

export async function stagehandChoice(
  labels: string[],
  goal: Goal,
  signal: AbortSignal,
): Promise<number | undefined> {
  const key = process.env.BROWSERBASE_API_KEY;
  if (
    process.env.HUGO_WEB_AGENT !== '1' ||
    !key ||
    !/^[!-~]{1,512}$/.test(key) ||
    signal.aborted ||
    process.env.DEBUG ||
    process.env.NODE_DEBUG ||
    process.env.PWDEBUG ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0'
  )
    return;
  const options = menu(labels, goal);
  if (!options?.some((label) => eligible(label, goal))) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(16000)]);
  let stop: () => void;
  const cancelled = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    deadline.addEventListener('abort', stop, { once: true });
  });
  try {
    return await Promise.race([choose(options, goal, key, deadline), cancelled]);
  } catch {
    // Provider responses can include private connection details. Abstain.
  } finally {
    deadline.removeEventListener('abort', stop!);
  }
}
