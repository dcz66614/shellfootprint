# ADR-006 — review-pack gate re-anchored to the T014 code-freeze commit (check-7 ruling)

- **Status:** Decided (main-chat decision 2026-12-01; Sam delegated the check-7 direction to the main chat at 21:01 GMT 2026-12-01)
- **Date:** 2026-12-01
- **Project:** P036 ShellFootprint (SPEC 1.0.0)
- **Context:** `verify:review-pack` check 7 anchors to the T013 candidate commit `9a7a6e0` and only allows review files + the five T013-PRECOND exact paths to have changed since. Between `9a7a6e0` and main HEAD `6cc457d` there are 91 commits touching 239 files: the P0 wave (6 fixes), the P1 wave (10 fixes) and all follow-ups (FIX-06-F01, FIX-09-F01, FIX-09-F01-F01, FIX-13-F01, FIX-13-F01-F03, FIX-13-F02, FIX-14-F01), every one independently reviewed FIX VERIFIED and merged, full suite 1260/1260, `verify:oracle` 1277 checks 0 failures. Every approved merge therefore trips check 7 by construction, and FIX-15's `serve` script change additionally trips check 8. The gate reads 60/62. The gate's intent was never "nothing may change since T013"; it is "after freeze, nothing moves except authorized paths". The freeze moved (T013 candidate -> T014 code freeze); the gate did not.
- **Freeze commit:** `6cc457d` (`6cc457dc0d8b8ab13725392e3f712a9df4db13f1`), "P036-T013-FIX-13-F02: post-merge acceptance log", 2026-12-01. This is the code freeze: all P0/P1 findings closed, all follow-ups landed, no open fix tasks remain.

## Decision

**Re-anchor the gate to `6cc457d` and re-express checks 7 and 8 in the freeze frame. The gate is not retired and not loosened.**

- **Check 7 allowlist (post-freeze, T014-authorized only):**
  - Prefixes: `release/` (all T014 release artifacts), `evidence/tests/t014-` (T014 acceptance logs and evidence), `scripts/verify-review-pack.ts` (the gate script itself, as before), `scripts/verify-release.ts` (the release verification gate; T014 acceptance requires `npm run verify:release`), `package.json` (bounded by check 8).
  - Exact paths only: `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md` (T014 outputs, plan §12.1 deliverables, none exist yet in the frozen tree), `docs/ADR-006-review-pack-reanchor.md` (this record).
  - **Deliberately no longer allowed:** `evidence/review/` and `evidence/tests/t013-` (the review pack is inside the frozen baseline; a post-freeze edit would rewrite the review record), and the T013-PRECOND exact paths (`METRICS_REPORT.md`, `evidence/tests/t010-deferred.md`, `package-lock.json`, `docs/ADR-003-*`, `docs/ADR-004-*`) — their one-time authorization was consumed by the prerequisites merge `e9b4a93`, which is inside the baseline. T014 closure records (REVIEW_REPORT.md preconditions 1 and 4) go to `evidence/tests/t014-*` or `release/`, never as edits to the frozen review files.
  - `src/`, `tests/`, `fixtures/`, `package-lock.json` and every other path stay disallowed, exactly as before.
- **"At least one review file changed" is replaced, not dropped silently.** Its premise (the review pack arrives as a diff vs the anchor) no longer holds: the pack is inside the anchor, so a clean frozen tree has an empty diff. Its substance (the pack was delivered) is already covered by checks 1–6, which verify the pack's existence, completeness, finding counts, fix-task coverage, cited lines and independence statement without any diff. Keeping the check would force manufacturing a change to pass the gate, which contradicts the freeze intent. The replacement check, keeping the total at 62, is **"the freeze commit contains the complete review pack"** (`git show 6cc457d:<each required file>` exists and is non-empty). It pins the gate's premise: the anchor must actually contain the pack it claims to freeze.
- **Check 8 becomes "package.json scripts unchanged vs freeze except the authorized `verify:release`".** The T013-authorized `verify:review-pack` addition is already inside the frozen baseline, so "unchanged" is now the passing state. At most one script may be added, it must be named `verify:release`, and its command is pinned to `node scripts/verify-release.ts` (name alone is not enough). Nothing may be removed; no other script may change value.

## Consequences

- The gate passes on the clean frozen tree and fails closed on any post-freeze change outside the T014 allowlist, including any future change to `src/rules/*.ts`, `src/parsers/*.ts`, `tests/**` or `fixtures/**`.
- T014 may only add release scaffolding (docs, release artifacts, the release gate). Any further product-code change after this ADR needs a new fix task and a new freeze commit — it cannot ride through the gate.
- REVIEW_REPORT.md preconditions 1 (FIX-01..15 complete + independent re-review) and 4 (freeze-time re-check of the P0/P1 list) are closed by T014 in `evidence/tests/t014-*`, not by editing the frozen report.

## Alternatives considered

1. **Retire the gate.** Rejected: it removes the only automated freeze guarantee; a later accidental `src/` edit would ship silently.
2. **Keep the `9a7a6e0` anchor and add the 239 wave paths to `ALLOWED_EXACT`.** Rejected: that permanently allowlists `src/rules/bash.ts`, `src/parsers/*.ts`, `tests/**` and the rest, so any future change to those files would pass the gate. Re-anchoring moves the baseline forward instead: the wave's paths are inside the baseline, and any *new* change to them fails. An allowlist of the wave is a hole; a moved baseline is a freeze.
3. **Loosen the gate to verify review-file integrity only.** Rejected: it would verify the pack while no longer bounding the tree — the freeze half of the gate's purpose would be gone.

## Impact

- `verify:review-pack` check 7 (and check 8) structural FAILs are closed by this ADR + the script change, not by weakening the gate. Check count stays 62.
- T014 is unblocked: the release proceeds from freeze commit `6cc457d` with only the allowlisted additions.
