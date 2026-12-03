// Playwright: Chromium, Firefox, WebKit against e2e/serve.mjs. Runs on the mini or CI, never the
// MacBook (heavy work). JSPI_CHROMIUM=<path to a Chromium 137+ binary> adds a chromium-jspi project
// for the specs tagged @jspi (Playwright 1.49's Chromium has no JSPI).

import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT || 4317);
const projects = [
  { name: 'chromium', use: { ...devices['Desktop Chrome'] }, grepInvert: /@jspi/ },
  { name: 'firefox', use: { ...devices['Desktop Firefox'] }, grepInvert: /@jspi/ },
  { name: 'webkit', use: { ...devices['Desktop Safari'] }, grepInvert: /@jspi/ },
];
if (process.env.JSPI_CHROMIUM) {
  projects.push({
    name: 'chromium-jspi',
    use: { ...devices['Desktop Chrome'], launchOptions: { executablePath: process.env.JSPI_CHROMIUM } },
    grep: /@jspi/,
  });
}

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.spec.mjs',
  timeout: 30000,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}` },
  projects,
  webServer: {
    command: process.env.E2E_DIST ? `node scripts/build.mjs && node e2e/serve.mjs ${port}` : `node e2e/serve.mjs ${port}`,
    url: `http://127.0.0.1:${port}/package.json`,
    reuseExistingServer: false,
  },
});
