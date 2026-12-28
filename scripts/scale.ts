// Full local replay. No env loader, provider, database, model client or worker.
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGzip, createGunzip } from 'node:zlib';
import { canonical, scenarioAt, total } from '../tests/scale/catalog';
import { simulate, type Turn, type Step } from '../tests/sim/engine';
import { renderScale, type ScaleSummary } from './scale-report';

type RecordLine = {
  n: number;
  id: string;
  group: string;
  title: string;
  why: string;
  zone: string;
  turns: (Turn & Pick<Step, 'replyTo' | 'reaction'> & { checks?: Step['plan'] })[];
  failure?: string;
};
type Report = ScaleSummary & { archiveHash: string; htmlHash: string };
const batch = 250;
const workers = Math.min(4, Math.max(1, availableParallelism() - 1));
const folder = resolve('.local/qa');
const archive = 'conversations.jsonl.gz';
const index = 'scale.json';
const name = 'scale.html';

function version() {
  const h = createHash('sha256').update(process.version);
  for (const p of [
    'src/planner',
    'tests/scale',
    'src/zone.ts',
    'tests/sim/engine.ts',
    'scripts/scale.ts',
    'scripts/scale-report.ts',
    'package-lock.json',
  ]) {
    const paths = p.includes('.')
      ? [p]
      : readdirSync(p)
          .filter((f) => f.endsWith('.ts'))
          .sort()
          .map((f) => join(p, f));
    for (const path of paths) h.update(path).update(readFileSync(path));
  }
  return h.digest('hex');
}
async function block(start: number) {
  const lines: string[] = [];
  for (let i = start; i < start + batch; i++) {
    const { spec, group } = scenarioAt(i);
    const r = await simulate(spec);
    const turns = r.turns.map((turn, k) => {
      const step = spec.steps[k];
      return {
        ...turn,
        replyTo: step.replyTo,
        reaction: step.reaction,
        checks: step.plan,
        planCount: step.count,
      };
    });
    lines.push(JSON.stringify({ ...r, n: i + 1, group, zone: spec.timeZone ?? 'America/Vancouver', turns }));
  }
  return lines.join('\n') + '\n';
}

// Keep at most one block in memory per process. The archive stays ordered
// even if a different CPU finishes first.
async function execute(path: string) {
  const pool: ChildProcess[] = [];
  const zip = createGzip({ level: 4 });
  const finished = pipeline(zip, createWriteStream(path, { mode: 0o600 }));
  const pending: Promise<string>[] = [];
  function request(worker: ChildProcess, start: number) {
    return new Promise<string>((resolve, reject) => {
      const crash = () => reject(new Error('A replay process exited at case ' + (start + 1)));
      worker.once('exit', crash);
      worker.once('message', (response: string) => {
        worker.off('exit', crash);
        resolve(response);
      });
      worker.send(start);
    });
  }
  try {
    for (let w = 0; w < workers; w++) {
      const child = fork(fileURLToPath(import.meta.url), ['worker'], {
        execArgv: ['--import', 'tsx'],
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC', NODE_ENV: 'test' },
        serialization: 'advanced',
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
      pool.push(child);
      pending.push(request(child, w * batch));
    }
    for (let start = 0; start < total; start += batch) {
      const w = (start / batch) % workers;
      const chunk = await pending[w];
      if (!zip.write(chunk)) await once(zip, 'drain');
      if (start + batch * workers < total) pending[w] = request(pool[w], start + batch * workers);
      if ((start + batch) % 10000 === 0) console.log('Replayed ' + (start + batch) + ' of ' + total);
    }
    zip.end();
    await finished;
  } finally {
    for (const child of pool) child.kill();
    if (!zip.writableEnded) zip.destroy();
  }
}

// Re-open the persisted gzip and independently verify every case number,
// normalized human transcript, turn action and speaker against the generator.
async function audit(path: string) {
  const stream = createGunzip();
  const done = pipeline(createReadStream(path), stream);
  const ids = new Set<string>();
  const seen = new Map<string, string>();
  const groups: Record<string, { total: number; passed: number; turns: number }> = {};
  const failures: { id: string; reason: string }[] = [];
  let turns = 0,
    passed = 0;
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    const row: RecordLine = JSON.parse(line);
    const { spec, group } = scenarioAt(ids.size);
    assert.equal(row.n, ids.size + 1);
    assert.equal(row.id, spec.id);
    assert(!ids.has(row.id));
    assert.equal(row.group, group);
    ids.add(row.id);
    const key = canonical(spec.steps);
    const duplicate = seen.get(key);
    seen.set(key, row.id);
    const counts = (groups[group] ??= { total: 0, passed: 0, turns: 0 });
    counts.total++;
    counts.turns += row.turns.length;
    turns += row.turns.length;
    const mismatch =
      row.turns.length !== spec.steps.length ||
      row.turns.some((t, i) => {
        const s = spec.steps[i];
        const sent = ['confirm', 'choice', 'details', 'approval', 'cancelled', 'locked'].includes(s.expect);
        const expected = JSON.stringify(s.plan);
        return (
          t.actor !== s.from ||
          t.text !== s.text ||
          t.replyTo !== s.replyTo ||
          t.reaction !== s.reaction ||
          t.expected !== s.expect ||
          t.actual !== s.expect ||
          t.sent.length !== Number(sent) ||
          JSON.stringify(t.checks) !== expected ||
          JSON.stringify(t.observed) !== expected
        );
      });
    const reason =
      row.failure ??
      (duplicate ? 'Duplicate of ' + duplicate : mismatch ? 'Transcript or outcome mismatch' : '');
    if (reason) {
      if (failures.length < 50) failures.push({ id: row.id, reason });
    } else {
      counts.passed++;
      passed++;
    }
  }
  await done;
  assert.equal(total, 100000);
  assert.equal(ids.size, total);
  return { total, unique: seen.size, turns, passed, failed: total - passed, groups, failures };
}

const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
function readCurrent(source: string): Report {
  const report: Report = JSON.parse(readFileSync(join(folder, index), 'utf8'));
  assert.equal(report.version, source, 'Planner or tests changed. Run npm run test:100k.');
  assert.equal(report.archiveHash, hash(readFileSync(join(folder, archive))), 'Transcript archive changed.');
  assert.equal(report.htmlHash, hash(readFileSync(join(folder, name))), 'Offline report changed.');
  assert.equal(report.status, 'passed');
  assert.equal(report.total, total);
  assert.equal(report.unique, total);
  assert.equal(report.passed, total);
  assert.equal(report.failed, 0);
  return report;
}

async function verify() {
  const source = version();
  const report = readCurrent(source);
  const result = await audit(join(folder, archive));
  assert.equal(version(), source, 'Source changed while auditing.');
  for (const key of Object.keys(result) as (keyof typeof result)[])
    assert.deepEqual(result[key], report[key], key + ' differs from saved summary');
  assert.equal(result.failed, 0);
  console.log(
    'Verified',
    result.unique,
    'distinct conversations and',
    result.turns,
    'turns against this source version.',
  );
}

async function run() {
  const start = Date.now();
  const source = version();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (process.argv.includes('--if-changed')) {
    try {
      const current = readCurrent(source);
      console.log('Reusing verified archive for unchanged planner and scenarios.');
      console.log('pass ' + current.passed);
      return;
    } catch {
      /* A missing, stale, failed or damaged result needs a full replay. */
    }
  }
  const disk = statfsSync(folder);
  if (disk.bavail * disk.bsize < 165 * 1024 ** 2)
    throw Error('Low disk space. Free storage before replaying 100,000 conversations.');
  const dir = mkdtempSync(join(folder, 'scale-'));
  try {
    const path = join(dir, archive);
    await execute(path);
    const result = await audit(path);
    assert.equal(
      source,
      version(),
      'The planner or conversations changed mid-run. Rerun to verify one version.',
    );
    const status: 'passed' | 'failed' = result.failed ? 'failed' : 'passed';
    const report = {
      ...result,
      ms: Date.now() - start,
      workers,
      status,
      version: source,
      generatedAt: new Date().toISOString(),
    };
    const packed = readFileSync(path);
    const html = renderScale(report, packed.toString('base64'));
    const manifest: Report = { ...report, archiveHash: hash(packed), htmlHash: hash(html) };
    writeFileSync(join(dir, name), html, { mode: 0o600 });
    writeFileSync(join(dir, index), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    renameSync(path, join(folder, archive));
    renameSync(join(dir, name), join(folder, name));
    renameSync(join(dir, index), join(folder, index));
    console.log(JSON.stringify({ ...report, failures: report.failures.slice(0, 3) }, null, 2));
    console.log('pass ' + result.passed + '\nfail ' + result.failed);
    if (result.failed) process.exitCode = 1;
  } finally {
    rmSync(dir, { recursive: true });
  }
}
if (process.argv[2] === 'worker') {
  process.on('message', async (start: number) => {
    process.send!(await block(start));
  });
} else if (process.argv.includes('--verify')) {
  await verify();
} else await run();
