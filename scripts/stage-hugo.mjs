// Allowlist only the production tree. Never deploy from the Mac pilot root.
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
const dest = resolve('.local/cloud/source');
mkdirSync(dest, { recursive: true, mode: 0o700 });
if (lstatSync(dest).isSymbolicLink()) throw Error('Unexpected staging path');
const files = ['src', 'public', 'next.config.ts', 'package.json', 'package-lock.json', 'tsconfig.json'];
const allowed = new Set([...files, '.gitignore', '.vercel', '.vercelignore', 'vercel.json', 'scripts']);
if (readdirSync(dest).some((k) => !allowed.has(k) || lstatSync(join(dest, k)).isSymbolicLink()))
  throw Error('Unexpected deployment file');
const checks = join(dest, 'scripts');
const synthetic = process.argv.includes('--paid-synthetic');
const sustained = process.argv.includes('--sustained');
const mixed = process.argv.includes('--mixed');
const routed = process.argv.includes('--routed');
if (mixed && (!sustained || !synthetic || routed))
  throw Error('Expected --paid-synthetic --sustained --mixed');
if (routed && (!sustained || !synthetic)) throw Error('Expected --paid-synthetic --sustained --routed');
if (sustained && !synthetic) throw Error('A sustained model check requires --paid-synthetic');
const probe = synthetic ? 'hugo-throughput.ts' : 'check-hugo-routing.ts';
if (
  existsSync(checks) &&
  readdirSync(checks, { withFileTypes: true }).some(
    (f) => !f.isFile() || !['check-hugo-routing.ts', 'hugo-throughput.ts'].includes(f.name),
  )
)
  throw Error('Unexpected deployment script');
// Remove retired routes and assets from the previous generated staging tree.
for (const dir of ['src', 'public']) rmSync(join(dest, dir), { recursive: true, force: true });
for (const file of files) {
  cpSync(file, join(dest, file), {
    recursive: true,
    filter: (p) => {
      if (lstatSync(p).isSymbolicLink()) throw Error('Unexpected deployment symlink');
      return !/(^|\/)\./.test(p);
    },
  });
}
const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'));
pkg.engines.node = '24.x';
writeFileSync(join(dest, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
// Only an explicit release check may exercise the two paid models.
// The probe uses fixed examples and the deployment's actual server settings.
const deployment = JSON.parse(readFileSync('deploy/hugo.vercel.json', 'utf8'));
for (const old of ['check-hugo-routing.ts', 'hugo-throughput.ts']) {
  if (old !== probe && existsSync(join(checks, old))) rmSync(join(checks, old));
}
if (process.argv.includes('--check-routing') || synthetic) {
  const source = join('scripts', probe);
  if (!lstatSync(source).isFile()) throw Error('Unexpected model check source');
  mkdirSync(checks, { recursive: true });
  cpSync(source, join(checks, probe));
  const mode = synthetic
    ? ' --paid-synthetic' +
      (sustained ? ' --sustained' : '') +
      (mixed ? ' --mixed' : routed ? ' --routed' : '')
    : process.argv.includes('--parallel-pair')
      ? ' --parallel-pair'
      : '';
  deployment.buildCommand = 'node --import tsx scripts/' + probe + mode + ' && ' + deployment.buildCommand;
} else if (existsSync(join(checks, probe))) {
  rmSync(join(checks, probe));
}
writeFileSync(join(dest, 'vercel.json'), JSON.stringify(deployment, null, 2) + '\n');
writeFileSync(join(dest, '.vercelignore'), '.env*\n.local\n.git\nnode_modules\n.next\n');
if (existsSync(join(dest, '.env.local'))) throw Error('Never include local secrets');
console.log('Hugo cloud source staged');
