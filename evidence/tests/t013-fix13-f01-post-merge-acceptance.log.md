# P036-T013-FIX-13-F01: post-merge acceptance log (main b24c25f)

- Merged: branch `t013-fix13-f01` (rebased tip `abdb5b7`) into main via merge commit
  `b24c25f` ("splatted positional slots keep their roles (review F-01 + FIX1,
  reviewed, fix-verified)").
- Re-review: independent re-review record `evidence/tests/t013-fix13-f01-rereview.md`,
  Verdict FIX VERIFIED. Rebase onto main `a64e716` verified clean (4 commits,
  zero conflicts) by the reviewer and re-done by main chat in the builder worktree.
- Acceptance re-run by main chat on main `b24c25f` (personally run, TMPDIR outside
  the worktree):
  - typecheck: exit 0
  - verify:oracle: 1277 checks, 0 failures — PASS
  - full suite: 29 files, 1254/1254 passed (base `a64e716` alone: 1231/1231;
    delta 23 = FIX-13-F01's 17 + FIX1's 6 new tests)
  - targeted: semantics pwsh + adversarial 189/189; parser (bash+pwsh) 172/172
- CLI repro on main (`--shell pwsh --cwd 'C:\ws' --format json`), personally run:
  - `Copy-Item .\src .\dest @files` → PARTIAL_UNKNOWN: READ src + WRITE dest +
    UNKNOWN (splat 23–29). No READ dest. Regression fixed.
  - `Move-Item .\src .\dest @files` → PARTIAL_UNKNOWN: READ src + WRITE dest +
    DELETE src + UNKNOWN. No READ/DELETE dest. Regression fixed.
  - `Set-Location @files .\x` → PARTIAL_UNKNOWN, headline cwd null, no READ.
    F-03 CLOSED (rules-layer UNKNOWN_CWD applies once FIX-13-F01 lands, as the
    FIX-13-F01-F03 review note predicted).
- Findings carried forward (none blocking this merge):
  - R-01 (P2, pre-existing, FIX == BASE): `Copy-Item .\src .\dest extra` — an
    excess third TOKEN positional still takes the destination role (READ dest +
    WRITE extra, COMPLETE). Suggest the F-06 follow-up cover it.
  - F-02 (P1, queued follow-up, unchanged): `Copy-Item -Path @files .\dest`
    still MISSING_DESTINATION + READ dest; `-LiteralPath` behaves identically,
    so the follow-up must cover both spellings plus the non-splat trigger.
    Dispatched after this merge.
- Frozen files untouched: fixtures/, ORACLE_INDEX.md, package-lock.json,
  evidence/s0/, METRICS_REPORT.md. No src/parsers/, src/core/, src/paths/ changes.
- P1 wave status: all 10 P1 fixes + all follow-ups now landed except the queued
  F-02 follow-up. T014 remains gated on the review-pack check-7 decision
  (Sam's call).
