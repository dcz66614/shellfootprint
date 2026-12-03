# P036-T013-FIX-13-F02: post-merge acceptance log (main 0c6dcda)

- Merged: branch `t013-fix13-f02` (tip `1e4fef1`) into main via merge commit
  `0c6dcda` ("named -Path/-LiteralPath + positional destination binding
  (review F-02, reviewed, fix-verified)"). Main had not moved since the
  branch base `19dc88b`, so no rebase was needed.
- Review: independent review record `evidence/tests/t013-fix13-f02-review.md`,
  Verdict FIX VERIFIED. 25-shape probe matrix: 12 intended changes, 13 shapes
  byte-identical to base. The MISSING_PATH convention (splat consumed by a
  named parameter leaves no value; same pinned convention as FIX-13-F01 for
  `-Path @files -Destination .\dest` and `Get-Content -Path @files`) was
  verified and accepted as not FAIL-worthy.
- Acceptance re-run by main chat on main `0c6dcda` (personally run, TMPDIR outside
  the worktree):
  - typecheck: exit 0
  - verify:oracle: 1277 checks, 0 failures — PASS
  - full suite: 29 files, 1260/1260 passed (base `19dc88b`: 1254/1254;
    delta 6 = F-02's new tests)
- CLI repro on main (`--shell pwsh --cwd 'C:\ws' --format json`), personally run:
  - `Copy-Item -Path @files .\dest` → PARTIAL_UNKNOWN: UNKNOWN + WRITE dest.
    No MISSING_DESTINATION, no READ dest. F-02 fixed.
  - `Copy-Item -Path .\a.txt .\dest` → COMPLETE: READ a.txt + WRITE dest.
    Non-splat trigger fixed.
  - `Move-Item -Path .\a.txt .\dest` → COMPLETE: READ a.txt + WRITE dest +
    DELETE a.txt. No DELETE dest.
  - `Copy-Item .\src .\dest @files` → PARTIAL_UNKNOWN: READ src + WRITE dest +
    UNKNOWN. FIX1 regression still fixed (no READ dest).
- Findings carried forward (none blocking this merge):
  - P2 (pre-existing, F-06 family): `Copy-Item -Path .\a.txt -Destination
    .\dest .\extra` unchanged — COMPLETE with READ extra. Suggest the F-06
    follow-up cover it together with R-01 (excess third TOKEN positional takes
    the destination role, also F-06 family).
  - NOTE (pre-existing convention): a splat consumed by a named parameter
    leaves no UNMODELLED_NODE trace (segment-span MISSING_* swallows it);
    FIX == BASE, report stays PARTIAL_UNKNOWN.
- Frozen files untouched: fixtures/, ORACLE_INDEX.md, package-lock.json,
  evidence/s0/, METRICS_REPORT.md. Only `src/rules/powershell.ts`
  (`handleCopyMove`) + tests + evidence logs changed.
- P1 wave status: all 10 P1 fixes + all P1 follow-ups (FIX-09-F01, FIX-14-F01,
  FIX-09-F01-F01, FIX-13-F01-F03, FIX-13-F01, FIX-13-F02) now landed. T014
  remains gated on the review-pack check-7 decision (Sam's call).
