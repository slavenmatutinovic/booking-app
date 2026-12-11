// =============================================================================
// ⚙️ D:\booking-app\playwright.config.ts (Zero-Dependency Clean Version)
// =============================================================================

import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean((globalThis as { process?: { env?: { CI?: string } } }).process?.env?.CI);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1, // Only 1 worker to prevent concurrent write database locks
  reporter: 'list',

  use: {
    // Standard static addresses matching your Vite frontend configuration rules
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  webServer: [
    {
      command: 'npm --prefix backend run dev',
      url: 'http://localhost:4000/api/health',
      reuseExistingServer: !isCI,
      timeout: 30_000,
    },
    {
      command: 'npm --prefix frontend run dev',
      url: 'http://localhost:5173',
      reuseExistingServer: !isCI,
      timeout: 30_000,
    },
  ],

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
