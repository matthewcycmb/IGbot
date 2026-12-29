// One isolated run for both manual and unattended QA. The running pilots keep
// their own build folders. Never start a worker or copy a production env file.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, stripVTControlCharacters } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, '.local', 'qa');
const latest = join(out, 'latest.json');
const lock = join(out, 'run.lock');
const onChange = process.argv.includes('--if-changed');
process.umask(0o077);
mkdirSync(out, { recursive: true });
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}
function write(name, text) {
  const dest = join(out, name);
  writeFileSync(dest + '.tmp', text);
  renameSync(dest + '.tmp', dest);
}
function files(base, dir) {
  return readdirSync(join(base, dir), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) return [];
      const relative = join(dir, entry.name);
      return entry.isDirectory() ? files(base, relative) : entry.isFile() ? [relative] : [];
    });
}
const keys = ['package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json', 'playwright.config.ts'];
function fingerprint(destination) {
  const hash = createHash('sha256').update(process.version);
  const paths = [...keys, ...['scripts', 'tests', 'src', 'public'].flatMap((d) => files(root, d))];
  for (const path of paths) {
    const source = join(root, path);
    const data = readFileSync(source);
    hash.update(path + '\0' + data.length + '\0').update(data);
    // Next finds the parent project's real node_modules via its lockfile.
    if (destination && path !== 'package-lock.json') {
      const dest = join(destination, path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    }
  }
  return hash.digest('hex');
}
function acquire() {
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const pid = Number(readFileSync(lock, 'utf8'));
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    if (err.code !== 'ESRCH') return false;
  }
  unlinkSync(lock);
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  return true;
}
const previous = readJson(latest);
function freeMiB() {
  const disk = statfsSync(out);
  return Math.floor((disk.bavail * disk.bsize) / 1024 ** 2);
}
const retrySpace = previous?.lowSpace && freeMiB() >= 350;
const reportsPresent = ['latest.html', 'scale.json', 'scale.html', 'conversations.jsonl.gz'].every((file) =>
  existsSync(join(out, file)),
);
if (
  onChange &&
  !retrySpace &&
  previous?.version === fingerprint() &&
  (reportsPresent || previous.status === 'failed')
) {
  if (!process.argv.includes('--watch'))
    console.log('No source changes. Previous run ' + previous.status + '.');
  process.exit(previous.status === 'passed' ? 0 : 1);
}
if (!acquire()) {
  console.log('Another QA run is active.');
  process.exit(onChange ? 0 : 2);
}
let stage;
const summary = {
  startedAt: new Date().toISOString(),
  finishedAt: null,
  version: '',
  status: 'running',
  suites: [],
  cases: [],
};
const env = {
  HOME: process.env.HOME,
  PATH: join(root, 'node_modules', '.bin') + ':' + process.env.PATH,
  TMPDIR: process.env.TMPDIR,
  LANG: 'en_US.UTF-8',
  TZ: 'UTC',
  NO_COLOR: '1',
  IGBOT_QA: '1',
  NEXT_TELEMETRY_DISABLED: '1',
  APPROVED_SCOPE: 'off',
};
function testDatabase() {
  const path = join(root, '.env.local');
  const config = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
  const url = URL.parse(process.env.TEST_DATABASE_URL ?? config.TEST_DATABASE_URL ?? '');
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !/^\/[\w-]+_test$/.test(url.pathname) ||
    url.searchParams.has('dbname') ||
    [process.env.DATABASE_URL, config.DATABASE_URL].some((value) => {
      const real = URL.parse(value ?? '');
      return real && real.pathname === url.pathname;
    })
  )
    return;
  return url.href;
}
function suite(name, args, extra = {}, kind = 'node') {
  const start = Date.now();
  const run = spawnSync(process.execPath, args, {
    cwd: kind === 'scale' ? root : stage,
    env: { ...env, ...extra },
    encoding: 'utf8',
    // The serial browser suite starts several fresh Chromium processes.
    // Give the whole suite the UI allowance without relaxing any individual
    // navigation, action, receipt or booking deadline.
    timeout: kind === 'scale' || kind === 'web' || name === 'Browser adapters' ? 900000 : 240000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const text = stripVTControlCharacters(
    [run.stdout ?? '', run.stderr ?? '', run.error?.message ?? ''].join('\n'),
  );
  const counts =
    kind === 'build'
      ? {}
      : {
          passed: Number((kind === 'web' ? /(\d+) passed\b/ : /^.*?\bpass (\d+)\s*$/m).exec(text)?.[1] ?? 0),
          failed: Number((kind === 'web' ? /(\d+) failed\b/ : /^.*?\bfail (\d+)\s*$/m).exec(text)?.[1] ?? 0),
        };
  const good = run.status === 0 && (kind === 'build' || (counts.passed > 0 && !counts.failed));
  // Report test names and small diagnostics only. Keep all connection strings out.
  const detail = good
    ? undefined
    : text
        .replace(/(?:postgres(?:ql)?|https?):\/\/\S+/g, '[endpoint]')
        .replaceAll(root, '[project]')
        .trim()
        .slice(-3000);
  const record = { name, status: good ? 'passed' : 'failed', ms: Date.now() - start, ...counts, detail };
  summary.suites.push(record);
  console.log(name, record.status, counts.passed ?? '', record.ms + ' ms');
  if (!good) console.error(detail);
  return good;
}
function fail(name, detail) {
  summary.suites.push({ name, status: 'failed', ms: 0, detail });
  console.error(name, detail);
}
function enoughSpace(minimum, task) {
  if (freeMiB() >= minimum) return true;
  summary.lowSpace = true;
  fail(task, 'Deferred to protect the local database. Automatic QA retries when 350 MiB is available.');
  return false;
}
function run() {
  summary.version = fingerprint();
  if (!enoughSpace(150, 'QA snapshot')) return;
  stage = mkdtempSync(join(out, 'run-'));
  summary.version = fingerprint(stage);
  const tests = readdirSync(join(stage, 'tests')).sort();
  const nodeTests = (list, concurrency = 3) => [
    '--import',
    'tsx',
    '--test',
    '--test-reporter=spec',
    // Avoid launching a full set of Chrome workers alongside other tests.
    // Keep the same application deadlines and all browser assertions.
    '--test-concurrency=' + concurrency,
    ...list.map((file) => join('tests', file)),
  ];
  suite('Conversations', nodeTests(['simulations.test.ts']), { IGBOT_WRITE_RESULTS: '1' });
  summary.cases = readJson(join(stage, 'scenarios.json')) ?? [];
  if (!Array.isArray(summary.cases) || summary.cases.length < 100 || summary.cases.some((r) => r.failure)) {
    fail('Conversation results', 'Inspect the first failed turn and the expected action.');
  }
  const unit = tests.filter((s) => s.endsWith('.test.ts') && s !== 'simulations.test.ts');
  // Concurrent Chrome processes can starve each other and exceed the real
  // checkout deadline. Exercise each browser fixture in order with no retries.
  const browser = unit.filter((s) =>
    /(?:-browser|-setmore|^guest-sandbox|^setmore-guest|^web-agent-(?:browser-use|render|live|stagehand))\.test\.ts$/.test(
      s,
    ),
  );
  suite('Unit tests', nodeTests(unit.filter((s) => !browser.includes(s))));
  if (summary.version !== fingerprint()) {
    fail('Browser adapters', 'Source changed during the run. The next check will use the new version.');
    return;
  }
  suite('Browser adapters', nodeTests(browser, 1));
  // The archive persists across snapshots. Reuse it only when both the
  // planner fingerprint and the generated report hashes still match.
  if (!enoughSpace(185, 'Conversation replay')) return;
  if (summary.version !== fingerprint()) {
    fail('Conversation replay', 'Source changed during the run. The next check will use the new version.');
    return;
  }
  const replay = suite(
    '100,000 conversations',
    ['--import', 'tsx', 'scripts/scale.ts', '--if-changed'],
    {},
    'scale',
  );
  if (replay) summary.scale = readJson(join(out, 'scale.json'));
  if (!enoughSpace(250, 'Database and browser tests')) return;
  const database = testDatabase();
  if (database)
    suite('Delivery and database', nodeTests(tests.filter((s) => s.endsWith('.db.ts'))), {
      TEST_DATABASE_URL: database,
    });
  else fail('Delivery and database', 'A dedicated TEST_DATABASE_URL ending in _test is required.');
  const modulePath = (path) => join(root, 'node_modules', path);
  if (!enoughSpace(250, 'Build and browser tests')) return;
  const built = suite(
    'Production build and types',
    [modulePath('next/dist/bin/next'), 'build', '--webpack'],
    { IGBOT_NO_BUILD_CACHE: '1' },
    'build',
  );
  if (built) {
    if (!enoughSpace(240, 'Phone and desktop')) return;
    const channel =
      process.env.CHROME_CHANNEL ?? (existsSync('/Applications/Google Chrome.app') ? 'chrome' : '');
    suite(
      'Phone and desktop',
      [modulePath('@playwright/test/cli.js'), 'test', '--workers=2'],
      { CHROME_CHANNEL: channel },
      'web',
    );
  } else fail('Phone and desktop', 'The test server needs a successful build.');
}
try {
  try {
    run();
  } catch (e) {
    fail('Runner', e.code ?? e.name);
  }
  summary.status = summary.suites.every((s) => s.status === 'passed') ? 'passed' : 'failed';
  summary.finishedAt = new Date().toISOString();
  const { renderReport } = await import('./qa-report.mjs');
  write('latest.html', renderReport(summary));
  write('latest.json', JSON.stringify(summary, null, 2));
  console.log(
    summary.cases.length +
      ' conversations · ' +
      summary.cases.reduce((n, r) => n + r.turns.length, 0) +
      ' turns · ' +
      join(out, 'latest.html'),
  );
  if (summary.status !== 'passed') process.exitCode = 1;
} finally {
  if (stage) rmSync(stage, { recursive: true });
  unlinkSync(lock);
}
