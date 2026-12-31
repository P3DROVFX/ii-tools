import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 47312);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium-iphone',
      use: {
        ...devices['iPhone 14'],
        browserName: 'chromium',
        channel: 'chrome',
      },
    },
    {
      name: 'webkit-iphone',
      use: {
        ...devices['iPhone 14'],
        browserName: 'webkit',
      },
    },
  ],
  webServer: {
    command: `PORT=${port} MOCK_PAIR_DELAY_MS=300 node mock/server.mjs`,
    url: `${baseURL}/manifest.webmanifest`,
    reuseExistingServer: !process.env.CI,
    timeout: 15_000,
  },
});
