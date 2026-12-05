import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:4183',
    serviceWorkers: 'block',
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4183 --strictPort --bypass-lock',
    url: 'http://127.0.0.1:4183',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 3_000 },
  },
});
