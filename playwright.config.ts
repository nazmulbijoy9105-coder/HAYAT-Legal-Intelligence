import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  expect: { timeout: 20000 },
  use: { baseURL: 'http://127.0.0.1:4173', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://127.0.0.1:4173',
    env: { PORT: '4173', NODE_ENV: 'test', GEMINI_API_KEY: 'test-only-key-must-not-enable-legal-output' },
    reuseExistingServer: !process.env.CI,
    timeout: 120000
  }
});
