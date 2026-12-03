# P036 T011 — deferred / known limitations

Recorded by the T011 builder, 2026-12-01. None of these blocks the
T011 completion definition (three-column UI, graph + tree, text
labels, always-visible disclaimer, four live screenshots); each is
either a pre-existing defect outside T011's file ownership or a
documented design fallback.

## D-01 (pre-existing, outside T011 ownership): root playwright.config.ts webServer never becomes ready on this VM

- Symptom: `npm run test:e2e` with the repo-root config times out
  after 120s: `Error: Timed out waiting 120000ms from config.webServer.`
  Reproduced twice (2026-12-01 ~04:41 UTC).
- Root cause (verified live): the config starts
  `npm run build && npm run preview -- --port 5173 --strictPort` and
  waits on `http://127.0.0.1:5173`, but on this VM Node resolves
  `localhost` to `::1` first, so `vite preview` binds `[::1]:5173`
  only — `curl http://[::1]:5173/` returns 200 while
  `curl http://127.0.0.1:5173/` returns 000. `npm run build` itself
  works fine (~10s).
- T011 workaround (inside its own ownership): the e2e suite uses
  `tests/e2e/playwright.config.ts` (no webServer; the spec spawns the
  real T010 `npm run serve` server itself in beforeAll) and
  `test:e2e` points at it. The root config is untouched.
- Follow-up: a FIX task (not T011) should fix the root config — e.g.
  add `--host 127.0.0.1` to the `preview` script or change the
  webServer `url`/`baseURL` to `http://localhost:5173` — and re-run
  the root config once to confirm. No S0-era evidence log shows the
  root e2e config ever ran green.

## D-02 (design fallback, per plan): layered SVG + list, not a force-directed graph

- The impact graph is a two-column layered SVG (command nodes left,
  effect nodes right, bezier edges) plus a plain-text relationship
  list underneath. This is the plan's stated failure fallback
  ("图布局可简化为分层 SVG/列表"), and it preserves the directory
  tree and the relations. A force-directed/auto-layout graph is out
  of scope for T011.

## D-03 (display-only): command-sequence segmentation is not a second parser

- The left column splits the typed input text at top-level `&&`,
  `||`, `;`, `|` (quote-aware, UTF-8 byte spans) purely for display.
  All effects, statuses and UNKNOWNs come from the API report; the
  splitter never decides an effect. An effect whose span starts on
  an operator (e.g. the piped-interpreter UNKNOWN, span 42–48) is
  attached to the segment after the operator.

## D-04 (honest): PowerShell screenshot carries the Windows NOT_TESTED limitation

- The PowerShell report's limitations include "Windows was not
  tested on this machine (NOT_TESTED); Windows paths were checked
  lexically only." (T010 F-04 record). The UI shows the report's
  limitations verbatim in the details panel; nothing hides it.

## D-05 (test hygiene): e2e runs with workers: 1

- All e2e tests share the single loopback server spawned in
  beforeAll. Parallel workers each ran `npm run build` and spawned
  their own server, racing on dist//dist-server/ outputs and
  tripping the 30s beforeAll hook timeout (observed 2026-12-01
  ~04:45 UTC). Single worker + 180s hook timeout is the fix; the
  suite takes ~25s.

## D-06 (naming): e2e spec is `*.e2e.ts`, not `*.spec.ts`

- Vitest (`npm test`) collects `**/*.spec.ts`, so a Playwright
  `*.spec.ts` under tests/e2e/ fails the full Vitest run
  ("Playwright Test did not expect test.beforeAll() to be called
  here", observed 2026-12-01 ~04:49 UTC). The spec is therefore
  `tests/e2e/ui.e2e.ts` with `testMatch: "**/*.e2e.ts"` in the local
  Playwright config. Full `npm test` is green again (845 tests).

## D-07 (not committed): Playwright `test-results/`

- Playwright writes per-run `test-results/` (error contexts). It is
  regenerable, not in .gitignore, and deliberately not committed.
  T011 did not edit .gitignore (outside its file ownership).

## F-03 (deferred by independent review, FIX1 2026-12-01; upstream rules defect, outside T011 ownership)

- Review finding (P2, not fixed here): PowerShell
  `Remove-Item -Recurse -Force .\temp\old.txt` deletes a file with
  an extension, but the analysis report classifies it as a
  directory / subtree.
- Command (verbatim): `Remove-Item -Recurse -Force .\temp\old.txt`
  (shell `pwsh`, cwd `C:\Users\sam\work`).
- Report verbatim (reproduced 2026-12-01 ~04:56 UTC with the real
  T009 CLI in this worktree,
  `npm run cli --silent -- analyze --shell powershell --cwd
  'C:\Users\sam\work' --command 'Remove-Item -Recurse -Force
  .\temp\old.txt' --format json`, exit 0,
  status `COMPLETE_WITHIN_SUBSET`):
  - effect `e1`: kind `DELETE`, target `temp\old.txt`,
    targetKind `directory`, scope `directory`,
    certainty `possible`, ruleId `pwsh.remove-item.delete`,
    reason `Remove-Item -Recurse deletes the temp\old.txt subtree`,
    sourceSpan bytes 28–42.
- Suggested fix direction (reviewer): the upstream PowerShell rule
  (`src/rules/powershell.ts`, T011 must not touch) should not mark
  a path with a file extension as a directory merely because
  `-Recurse` is present — e.g. treat a trailing path with an
  extension (`.txt`) as a file / exact target, and only keep
  directory/subtree scope when the path is extensionless or known
  to be a directory.
- UI faithfulness confirmed (FIX1): the UI only renders the report
  verbatim and invents nothing — `EffectDetails.tsx` prints
  `targetKind` as-is and `reason` as-is, maps scope `directory` to
  the label “目录子树”, and the directory tree builds its node from
  the report's `targetKind`. The wrong “directory” label on screen
  is the upstream report's wording, not a UI fabrication.
- Follow-up: a separate FIX task (not T011) must fix
  `src/rules/powershell.ts` (plus its semantics/fixture tests) and
  re-run the PowerShell screenshot case.

## N-01 — Trailing dangling operator yields an empty tail segment (P2, pre-existing, cosmetic, deferred)

- Found by the independent re-reviewer (2026-12-01 ~05:03 UTC), not
  introduced by T011 or FIX1: `cmd &` splits to `["cmd", ""]`;
  `a &&`, `a ;`, `a |` behave the same. All operators share one
  trailing `pushSegment`, so a dangling operator at end of input
  always produces an empty last segment. Display-only cosmetic
  issue: effects and status are unaffected (they come from the
  report), only the command-sequence pane shows an empty segment.
- Suggested fix (later FIX task): drop the trailing segment when it
  is empty. Not fixed in T011: the re-reviewer marked it
  non-blocking, and it predates T011.
- Status: deferred, recorded by the coordinator before merge.
