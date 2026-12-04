import { defineConfig } from '@playwright/test'
import { availableParallelism } from 'node:os'

const ci = !!process.env['CI']

/**
 * Specs that measure wall-clock time or animation frames (a startup budget, paste pacing, a flood
 * kept responsive, spring motion, clip playback) or take a process-wide resource (the
 * single-instance lock). They run in a pass of their own, one at a time, after the parallel pool
 * has finished, so no other Electron instance competes with them for CPU.
 */
const SOLO = /(^|[\\/])(perf|paste-pacing|motion|workspace-motion|aira-clips|deep-link|summon|session-host)\.spec\.ts$/

/**
 * Every test launches its own Electron instance with a fresh profile and simulators on port 0, so
 * spec files run side by side. Hosted runners have 3–4 cores: CI uses 3 workers, local runs half
 * the cores (at most 6); E2E_WORKERS overrides both. Tests inside one file stay in order.
 */
const workers = Number(process.env['E2E_WORKERS']) || (ci ? 3 : Math.min(6, Math.max(1, Math.floor(availableParallelism() / 2))))

export default defineConfig({
  globalSetup: require.resolve('./e2e/build-fixture'),
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers,
  // Locally a failure is a failure: no retry hides a flake. CI allows one retry, and every test
  // that needed it is reported as flaky (the list summary; flaky-reporter: a warning annotation,
  // the job summary and test-results/flaky.json). A flaky test is a bug to fix, not a pass.
  retries: ci ? 1 : 0,
  reporter: ci ? [['github'], ['list'], ['html', { open: 'never' }], ['./e2e/support/flaky-reporter.ts']] : 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'parallel', testIgnore: SOLO },
    // Runs after the pool. A test that fails outright in the pool skips this pass (the run is red
    // already). Naming a solo spec runs the pool first too: add --no-deps to run only it.
    { name: 'solo', testMatch: SOLO, workers: 1, dependencies: ['parallel'] }
  ]
})
