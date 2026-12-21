import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

function resolveBuildSha(): string {
  const fromEnv = (
    process.env.VITE_BUILD_SHA ||
    process.env.LTPOS_BUILD_SHA ||
    process.env.RELEASE_BUILD_SHA ||
    process.env.GIT_SHA ||
    (process.env.GITHUB_SHA ? process.env.GITHUB_SHA.slice(0, 7) : '')
  ).trim();
  if (fromEnv) return fromEnv;
  try {
    const out = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    if (out) return out;
  } catch {
    // git unavailable (e.g. packaged source archive)
  }
  return 'dev';
}

const buildSha = resolveBuildSha();

// Dev server only: VITE_API_BASE defaults to the relative /api/v1, so forward API and discovery
// calls to the local POS backend (override the target with VITE_PROXY_TARGET).
const target = process.env.VITE_PROXY_TARGET ?? 'http://127.0.0.1:8000';

export default defineConfig({
  plugins: [react()],
  define: {
    'import.meta.env.VITE_BUILD_SHA': JSON.stringify(buildSha),
  },
  server: { proxy: { '/api': target, '/discovery': target, '/health': target } },
});
