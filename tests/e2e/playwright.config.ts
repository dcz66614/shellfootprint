/**
 * P036 T011 — Playwright config for the UI e2e suite.
 *
 * This suite drives the REAL loopback server (`npm run serve`, the
 * T010 documented start path), which the spec spawns itself in
 * beforeAll (detached, whole process group killed in afterAll).
 * There is intentionally no `webServer` here: the repo-root
 * playwright.config.ts starts `vite preview` and waits on
 * http://127.0.0.1:5173, but on this VM vite preview binds IPv6
 * [::1]:5173 only (Node resolves `localhost` to ::1 first), so the
 * root config's webServer wait times out after 120s and no e2e test
 * ever runs. That is a pre-existing repo-config defect, outside
 * T011's file ownership (playwright.config.ts and the `preview`
 * script are not T011 files); it is recorded in
 * evidence/tests/t011-deferred.md for a follow-up FIX task instead
 * of being worked around by editing files T011 must not touch.
 */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  // Vitest (npm test) collects **/*.spec.ts, so the e2e spec is
  // named *.e2e.ts and matched explicitly here instead.
  testMatch: "**/*.e2e.ts",
  // One worker: all tests share the single loopback server spawned
  // in beforeAll. Parallel workers would each run `npm run build`
  // and spawn their own server concurrently, racing on dist/ and
  // dist-server/ outputs and tripping the beforeAll hook timeout.
  workers: 1,
  reporter: "list",
  timeout: 120_000,
});
