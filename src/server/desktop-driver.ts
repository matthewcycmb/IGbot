// Server-only. The worker creates the disposable browser and its document.
// A caller can never pass a CLI command, app name, ref, URL or typed text.
import childProcess from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

type Target = {
  pid: number;
  title: string;
  label: 'Book table' | 'Search' | 'Check availability' | `Open ${number}`;
};
type Command = 'status' | 'list-windows' | 'snapshot' | 'click';

const app = 'Google Chrome';
const envelope = z.object({
  version: z.literal('2.7'),
  command: z.string(),
  ok: z.literal(true),
  data: z.unknown(),
});
const info = z.object({
  version: z.literal('1.4.1'),
  permissions: z.object({ accessibility: z.object({ state: z.string() }) }),
  supported_surfaces: z.array(z.string()),
});
const windows = z
  .array(
    z.object({
      pid: z.number().int(),
      process_instance: z.string().min(1).nullable().optional(),
      id: z.string(),
      app_name: z.string(),
      title: z.string(),
      accessible: z.boolean(),
      minimized: z.boolean().nullable().optional(),
      visible: z.boolean().nullable().optional(),
    }),
  )
  .max(64);
const snapshot = z.object({
  app: z.literal(app),
  complete: z.literal(true),
  truncated: z.literal(false).optional(),
  snapshot_id: z.string().regex(/^s[a-z0-9]{1,32}$/),
  window: z.object({ id: z.string(), title: z.string() }),
  tree: z.unknown(),
});
const node = z.object({
  role: z.string(),
  name: z.string().optional(),
  ref_id: z.string().optional(),
  available_actions: z.array(z.string()).optional(),
  subtree_truncated: z.literal(false).optional(),
  children: z.array(z.unknown()).optional(),
});
const click = z.object({
  action: z.literal('click'),
  disposition: z.object({ delivery: z.enum(['delivered_verified', 'delivered_unverified']) }),
  steps: z.array(z.object({ mechanism: z.literal('semantic_api'), outcome: z.string() })).min(1),
});

function isolated() {
  return (
    process.env.HUGO_ISOLATED_DESKTOP === '1' &&
    !process.env.DEBUG &&
    !process.env.NODE_DEBUG &&
    !process.env.PWDEBUG
  );
}

// Preserve the session bus on Linux. Never forward provider tokens, debug
// options, helper overrides or another desktop agent's persistent ref store.
async function withDriver<T>(
  fn: (run: (command: Command, args?: string[]) => Promise<unknown>) => Promise<T>,
) {
  if (!['darwin', 'linux'].includes(process.platform)) throw Error();
  const pkg = findPackageJSON('agent-desktop', pathToFileURL(join(process.cwd(), 'package.json')));
  if (!pkg) throw Error();
  const bin = join(dirname(pkg), 'bin');
  const runner = join(bin, 'agent-desktop-' + process.platform + '-' + process.arch);
  const home = await mkdtemp(join(tmpdir(), 'hugo-desktop-'));
  try {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'production',
      PATH: '/usr/bin:/bin',
      HOME: home,
      AGENT_DESKTOP_HOME: home,
      AGENT_DESKTOP_SNAPSHOT_TTL_SECS: '12',
    };
    if (process.platform === 'darwin')
      env.AGENT_DESKTOP_MACOS_HELPER_PATH = join(bin, 'agent-desktop-macos-helper-darwin-' + process.arch);
    else
      for (const name of [
        'DISPLAY',
        'WAYLAND_DISPLAY',
        'XAUTHORITY',
        'XDG_RUNTIME_DIR',
        'DBUS_SESSION_BUS_ADDRESS',
      ])
        if (process.env[name]) env[name] = process.env[name];
    return await fn(async (command, args = []) => {
      const output = await new Promise<string>((resolve, reject) => {
        childProcess.execFile(
          runner,
          [command, ...args],
          {
            env,
            cwd: home,
            encoding: 'utf8',
            timeout: 3500,
            maxBuffer: 512 * 1024,
            killSignal: 'SIGKILL',
            shell: false,
          },
          (error, stdout) => (error ? reject(Error()) : resolve(stdout)),
        );
      });
      const result = envelope.parse(JSON.parse(output));
      if (result.command !== command) throw Error();
      return result.data;
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

function accessible(raw: unknown) {
  const status = info.parse(raw);
  return status.permissions.accessibility.state === 'granted' && status.supported_surfaces.includes('window');
}
export async function desktopStatus() {
  try {
    const accessibility = await withDriver(async (run) => accessible(await run('status')));
    return { installed: true, accessibility, isolated: isolated() };
  } catch {
    return { installed: false, accessibility: false, isolated: isolated() };
  }
}

function exactWindow(raw: unknown, target: Target) {
  const found = windows.parse(raw).filter((w) => w.pid === target.pid);
  const w = found[0];
  if (
    found.length !== 1 ||
    w.app_name !== app ||
    !w.process_instance ||
    !w.accessible ||
    w.minimized ||
    typeof w.visible !== 'boolean' ||
    !/^w-[a-zA-Z0-9._-]{1,192}$/.test(w.id) ||
    (w.title !== target.title && w.title !== target.title + ' - ' + app)
  )
    throw Error();
  return w;
}

function reviewedRef(raw: unknown, window: ReturnType<typeof exactWindow>, label: Target['label']) {
  const s = snapshot.parse(raw);
  if (s.window.id !== window.id || s.window.title !== window.title) throw Error();
  let ref: string | undefined;
  let count = 0;
  const refs = new Set<string>();
  function visit(value: unknown, web: boolean, level: number) {
    if (++count > 1500 || level > 48) throw Error();
    const item = node.parse(value);
    if (item.ref_id) {
      if (
        !/^@s[a-z0-9]{1,32}:e[0-9]{1,8}$/.test(item.ref_id) ||
        !item.ref_id.startsWith('@' + s.snapshot_id + ':e') ||
        refs.has(item.ref_id)
      )
        throw Error();
      refs.add(item.ref_id);
    }
    if (item.role === 'button' && item.name === label) {
      if (!web || ref || !item.ref_id || !item.available_actions?.includes('Click')) throw Error();
      ref = item.ref_id;
    }
    for (const child of item.children ?? []) visit(child, web || item.role === 'webarea', level + 1);
  }
  visit(s.tree, false, 0);
  if (!ref) throw Error();
  return ref;
}

// The caller must bind a reviewed document to a unique random title. A
// successful click is not proof of a merchant result. Verify it separately.
export async function clickReviewedButton(target: Target): Promise<void> {
  try {
    const { pid, title, label } = target;
    if (
      !isolated() ||
      !Number.isSafeInteger(pid) ||
      pid <= 1 ||
      pid > 2147483647 ||
      typeof title !== 'string' ||
      !/^Hugo review [0-9a-f]{32}$/.test(title) ||
      typeof label !== 'string' ||
      !/^(?:Book table|Search|Check availability|Open (?:[1-9]|[1-3]\d|40))$/.test(label)
    )
      throw Error();
    await withDriver(async (run) => {
      if (!accessible(await run('status'))) throw Error();
      const identify = async () =>
        exactWindow(await run('list-windows', ['--app', app, '--timeout-ms', '2000']), { pid, title, label });
      const w = await identify();
      const sameWindow = async () => {
        const current = await identify();
        if (
          !isolated() ||
          current.id !== w.id ||
          current.title !== w.title ||
          current.process_instance !== w.process_instance
        )
          throw Error();
        return current;
      };
      // Chrome can temporarily report its window as occluded during an OS
      // transition. Wait only before dispatch. Discard stale refs and take
      // a new snapshot after visibility returns on the exact same process.
      let visible = w.visible;
      let ref: string | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (!visible) {
          await wait(150);
          visible = (await sameWindow()).visible;
          if (!visible) continue;
        }
        const tree = await run('snapshot', [
          '--app',
          app,
          '--window-id',
          w.id,
          '-i',
          '--max-depth',
          '48',
          '--timeout-ms',
          '2300',
        ]);
        const candidate = reviewedRef(tree, w, label);
        visible = (await sameWindow()).visible;
        if (visible) {
          ref = candidate;
          break;
        }
      }
      if (!ref) throw Error();
      // The action itself is never retried, including on an ambiguous result.
      const result = click.parse(await run('click', [ref, '--timeout-ms', '1800']));
      if (!result.steps.some((s) => s.outcome === 'succeeded')) throw Error();
    });
  } catch {
    throw Error('Hugo could not verify the desktop action. Check its outcome before trying again.');
  }
}
