import { defineConfig } from '@playwright/test';

const port = process.env.IGBOT_QA === '1' ? 3176 : 3174;
const origin = 'http://127.0.0.1:' + port;

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.spec.ts',
  use: {
    baseURL: origin,
    channel: process.env.CHROME_CHANNEL || undefined,
    reducedMotion: 'reduce',
  },
  webServer: {
    command: 'npm run start -- --hostname 127.0.0.1 --port ' + port,
    url: origin,
    env: {
      APPROVED_SCOPE: 'off',
      APP_ORIGIN: origin,
      UNIPILE_API_KEY: '',
      OPENAI_API_KEY: '',
    },
    timeout: 60000,
  },
});
