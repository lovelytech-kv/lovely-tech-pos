import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const BACKEND_DIR = fileURLToPath(new URL('../backend', import.meta.url));
const FRONTEND_DIR = fileURLToPath(new URL('.', import.meta.url));
const E2E_DB_NAME = 'lovely_tech_e2e_test';

function readBackendEnv(): Record<string, string> {
  const envPath = fileURLToPath(new URL('../backend/.env', import.meta.url));
  const values: Record<string, string> = {};
  if (!existsSync(envPath)) return values;
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    values[line.slice(0, idx).trim()] = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
  }
  return values;
}

/**
 * Resolve the isolated E2E database URL. Never falls back to production or to
 * lovely_tech_test15: when only a base URL is available the database name is
 * replaced with lovely_tech_e2e_test, and the result must contain "test".
 */
function resolveE2eDatabaseUrl(): string {
  const direct = (process.env.E2E_DATABASE_URL || '').trim();
  if (direct) {
    const name = direct.split('?')[0].split('/').pop() || '';
    if (!/test/i.test(name)) {
      throw new Error(`E2E_DATABASE_URL must point at a test database (got '${name}')`);
    }
    return direct;
  }
  const backendEnv = readBackendEnv();
  const base =
    process.env.DATABASE_URL ||
    process.env.LTPOS_DATABASE_URL ||
    backendEnv.DATABASE_URL ||
    backendEnv.LTPOS_DATABASE_URL;
  if (!base) {
    throw new Error(
      'No E2E database URL. Set E2E_DATABASE_URL or provide backend/.env with DATABASE_URL, then run `python scripts/e2e_prepare_db.py --reset`.',
    );
  }
  const replaced = base.replace(/\/[^/?]+(?=\?|$)/, `/${E2E_DB_NAME}`);
  const name = replaced.split('?')[0].split('/').pop() || '';
  if (!/test/i.test(name)) {
    throw new Error(`Resolved E2E database name must contain 'test' (got '${name}')`);
  }
  return replaced;
}

const apiPort = Number(process.env.E2E_API_PORT ?? 8010);
const webPort = Number(process.env.E2E_WEB_PORT ?? 5170);
const apiUrl = (process.env.E2E_API_URL ?? `http://127.0.0.1:${apiPort}`).replace(/\/$/, '');
const baseURL = (process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${webPort}`).replace(/\/$/, '');
const e2eDatabaseUrl = resolveE2eDatabaseUrl();
const pythonBin = process.env.E2E_PYTHON ?? 'python';

export default defineConfig({
  testDir: '.',
  testMatch: ['e2e/**/*.spec.ts', 'tests/e2e/**/*.spec.ts'],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: `${pythonBin} -m uvicorn app.main:app --host 127.0.0.1 --port ${apiPort}`,
      cwd: BACKEND_DIR,
      url: `${apiUrl}/api/v1/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        DATABASE_URL: e2eDatabaseUrl,
        LTPOS_DATABASE_URL: '',
        APP_ENV: 'test',
        API_HOST: '127.0.0.1',
        API_PORT: String(apiPort),
        REQUIRE_VERIFIED_BACKUP_FOR_CLOSE: 'false',
        LTPOS_ALLOW_MISSING_ENV: '1',
        LTPOS_NTP_ENABLED: 'false',
        UPDATE_CHECK_ENABLED: 'false',
        LTPOS_UPDATE_CHECK_ENABLED: 'false',
        SECRET_KEY:
          process.env.SECRET_KEY || 'e2e-test-secret-key-not-for-production-0123456789',
      },
    },
    {
      command: `npm run dev -- --host 127.0.0.1 --port ${webPort}`,
      cwd: FRONTEND_DIR,
      url: baseURL,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        ...process.env,
        VITE_PROXY_TARGET: apiUrl,
      },
    },
  ],
});
