// Keep Next's build output away from the running organizer's .next directory.
import { cpSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const cwd = resolve('.local/group-pilot');
mkdirSync(cwd, { mode: 0o700, recursive: true });
for (const item of [
  'src',
  'scripts',
  'tests',
  'public',
  'tsconfig.json',
  'playwright.config.ts',
  'package.json',
  'next.config.ts',
])
  cpSync(item, resolve(cwd, item), { recursive: true });
// The second build needs no persistent webpack cache.
const result = spawnSync(
  process.execPath,
  [resolve('node_modules/next/dist/bin/next'), 'build', '--webpack'],
  {
    cwd,
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG,
      HUGO_DASHBOARD: '1',
      IGBOT_NO_BUILD_CACHE: '1',
    },
  },
);
process.exitCode = result.status ?? 1;
