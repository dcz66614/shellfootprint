# P036 T013-FIX-08 — Re-review of the rebase increment (independent, second review)

- Reviewer: independent re-reviewer, fresh session, unrelated to builder and first-round reviewer.
- Worktree (read-only, detached HEAD): `~/workspace/projects/P036-shellfootprint-t013-fix08-rereview`
- Branch under review: `t013-fix08`, HEAD `2eed80c`
- Base of the increment: `15fdca5` (pre-rebase FIX-08 commit); rebase base: main `f820518`
  (FIX-07 / FIX-09 merges). Rebased FIX-08 commit: `57ca521`; follow-up commit: `2eed80c`.
- Scope (per task): ONLY the rebase increment — conflict resolutions, the new inline
  `-fFILE` / `--file=FILE` guard, and the `grep -f ..` test update. The FIX-08 body
  itself was already FIX VERIFIED in round one (0×P0/P1) and is not re-reviewed here,
  except to confirm nothing of it was lost in the rebase.
- No product code was modified by this review. Only this record and the CLI repro log
  (`evidence/tests/t013-fix08-rereview-cli-repro.log`) were written, both inside this
  review worktree.

## Verdict: FIX VERIFIED — 0×P0, 0×P1, 1×P2, 1×P3

The rebase increment is behaviorally correct: the inline guard is a faithful copy of
the reviewed separate-`-f` guard, the test expectations match real CLI output span
for span, and all gates pass. The two findings are comment-only (no runtime effect)
and do not block the merge; both are in the merged F-09 header paragraph itself
and are one-line fixes for the coordinator.

## 1. Rebase conflict resolutions

### 1a. `src/rules/bash.ts` module-header F-09 paragraph — both halves retained, with one stale sentence (P2)

Checked the merged paragraph (lines 47–65) against both parents:

- Main `f820518` (FIX-07 half): "every recursive `rm`/`rmdir` target is now forced to
  directory/directory/possible by command semantics … `rmdir`'s target is a directory
  by command semantics (RR-01, T006-FIX2) and likewise reports possible."
- Pre-rebase `15fdca5` (FIX-08 half): read paths fail closed (`handlePathOperand`,
  `grep -f` loop, input redirections → UNKNOWN `unknown.dotdot-target` /
  `DOTDOT_TARGET` when the resolved `displayTarget` is `..`-final); `rmdir` was
  "always directory/directory with `resolvePath`'s certainty" under the old
  T006-FIX1 narrowing.

Merged text correctly carries FIX-07's generalisation ("Every recursive `rm`/`rmdir`
target is forced to directory/directory/possible by command semantics (see
`handleRm`, T013-FIX-07 generalising the T006-FIX1 / F-07 narrowing) … that is the
shape the oracle pins for SF-B-04") and FIX-08's read-path fail-closed paragraph,
and correctly drops the superseded "Only `..`-class targets … are forced" narrowing.
No FIX-08 guard content was lost: `isDotDotTarget` / `DOTDOT_MESSAGE` are present
(8 occurrences of `isDotDotTarget` in the file vs 7 pre-rebase — the +1 is the new
inline guard call site), with guard call sites at the redirect path (line ~1116),
`handlePathOperand` (~1334), the separate `-f` loop (~1411) and the inline loop
(~1449).

**P2 — stale `rmdir` certainty sentence contradicts the code and the paragraph
itself.** The merged paragraph still contains the pre-rebase FIX-08 sentence:

> "`rmdir`'s target is a directory by command semantics (RR-01, T006-FIX2) and is
> therefore always directory/directory with `resolvePath`'s certainty."

That is false now. The code (`handleRm`, recursive branch) forces
`certainty: "possible"` for every non-pattern recursive target including `rmdir`,
and its own comment says "`rmdir` … now also reports possible, matching the
recursive-`rm` form". The tests pin it: `rmdir ./empty` and `rmdir ../outside`
both expect `certainty: "possible"` (`tests/semantics/bash.test.ts`, lines ~450–466),
whereas `resolvePath`'s certainty for `./empty` would be `known`. The sentence
also contradicts the paragraph's own first sentence ("Every recursive `rm`/`rmdir`
target is forced to directory/directory/possible"). Fix: replace the sentence with
the FIX-07 wording, e.g. "`rmdir`'s target is a directory by command semantics
(RR-01, T006-FIX2) and likewise reports possible."

Observation (not a finding): the retained closer "Write, delete and traversal targets
keep their existing semantics" is ambiguous now that FIX-07 changed recursive-delete
semantics; it reads as a guard-scope statement (the DOTDOT guard does not apply to
them), which is true, but after the paragraph just described the new delete
semantics it could mislead. Suggested reword: "The DOTDOT guard does not apply to
write, delete or traversal targets".

**P3 — literal `\u2014` escape in the merged paragraph (line 53).** The file
literally contains the seven characters `\u2014` where an em dash was intended:

> `* narrowing) \u2014 that is the shape the oracle pins for SF-B-04.`

Cosmetic only (a `*` comment), but it is visible in the source. Replace with the
literal `—` character.

### 1b. `tests/adversarial/adversarial.test.ts` file-header comment — both FIXED entries retained

The header now lists both:

- "FIXED by T013-FIX-07 (was KNOWN T011 F-03): PowerShell `Remove-Item -Recurse` …
  now labelled file/exact/known; the flipped test below pins the fix." (plus the
  P2-22 note that `Remove-Item .\mydir` without `-Recurse` is still file/exact), and
- "FIXED by T013-FIX-08 (was KNOWN T005 F-09): Bash `cat ..` … The Bash read path
  now fails closed the same way; the old behaviour is pinned only in git history."

Both entries are present, accurate against the code, and the FIX-07 test flip
(`rm -rf ./mydir` / `rm -r ./mydir` → directory/directory/possible) is in the file.
No conflict markers anywhere: `grep -rn '<<<<<<<\|=======\|>>>>>>>' src/ tests/`
returns nothing (whole-tree check likewise clean).

## 2. New guard: inline `-fFILE` / `--file=FILE` in `handleGrep` — same pattern, no overreach

The guard (bash.ts, inline-values loop, ~line 1449) is the separate-`-f` guard
(~line 1411) with only the span/input source changed:

| | separate `-f FILE` | inline `-fFILE` / `--file=FILE` |
|---|---|---|
| condition | `isDotDotTarget(resolved.displayTarget)` | identical |
| unknown | `addUnknown("unknown.dotdot-target", "DOTDOT_TARGET", span, DOTDOT_MESSAGE, DOTDOT_MESSAGE)` | identical, span = `inlineSpan` (value portion of the flag) |
| exec | `outcome.suppressExec = true; continue;` | identical |
| otherwise | READ `bash.grep.read` via `fileForm(resolved)` | identical |

It runs inside the FIX-09 inline loop, so it can only fire on values already
classified as inline pattern-file reads; non-`..` inline values still get their
READ (verified by CLI control below). The guard's own comment correctly cites
"T013-FIX-08, P2-2 follow-up on rebase".

No-overreach controls, all run through the real CLI (see §4):

- `grep --file=patterns.txt foo.txt` → COMPLETE_WITHIN_SUBSET, READ patterns.txt
  12-24, READ foo.txt 25-32, EXEC — normal inline READ untouched.
- `grep -fpatterns.txt foo.txt` → COMPLETE_WITHIN_SUBSET, READ patterns.txt 7-19,
  READ foo.txt 20-27, EXEC.
- `grep -e foo foo.txt` → COMPLETE_WITHIN_SUBSET, READ foo.txt 12-19, EXEC —
  inline `-e` unaffected.
- `grep --file=../outside foo.txt` → COMPLETE_WITHIN_SUBSET, READ `../outside`
  12-22 — `../outside` is not `..`-final, so no DOTDOT, exactly as the separate
  form: `grep -f ../outside foo.txt` gives the same READ 8-18 + COMPLETE, and
  `cat ../outside` gives READ + COMPLETE. Inline and separate guards agree.
- `grep --file=./dir/.. foo.txt` → READ `.` 12-20 + COMPLETE: `./dir/..`
  normalises to `.`, not `..`-final — pre-existing `resolvePath` behaviour,
  outside this guard's scope.

## 3. `tests/semantics/bash.test.ts` — `grep -f ..` update + new inline tests match real behaviour

Commit `2eed80c` (21 insertions, 4 deletions, test file only) makes exactly the
two changes tasked:

- `grep -f .. foo.txt`: with `-f` every positional is a search path (FIX-09), so
  `foo.txt` is now READ (11-18) and there is no STDIN unknown; the `..` pattern
  file itself stays DOTDOT_TARGET 8-10 with EXEC suppressed. The old expectation
  (no READ at all + STDIN unknown) was the pre-FIX-09 reading where `foo.txt`
  was misread as the pattern.
- New test pins both inline spellings: `grep --file=.. foo.txt` → READ foo.txt
  15-22 + DOTDOT_TARGET 12-14; `grep -f.. foo.txt` → READ foo.txt 10-17 +
  DOTDOT_TARGET 7-9.

All three expectations were reproduced exactly by the CLI (§4), including spans.
The dotdot `describe` block went from 5 tests pre-rebase to 6 (the +1 is the new
inline test); no FIX-08 test was dropped in the rebase.

## 4. Evidence — commands personally run in this review worktree

Worktree: detached HEAD `2eed80c`, `git status` clean apart from this review's
own evidence files; `npm ci` run first (fresh worktree had no `node_modules`).

- `npm run typecheck` → exit 0, no errors.
- `npx vitest run tests/semantics/bash.test.ts tests/adversarial/adversarial.test.ts`
  → 2 files passed, **238/238 tests** (bash semantics 187, adversarial 51).
- `npm run verify:oracle` → **1277 checks, 0 failures**; 60 fixtures; PASS.
- CLI repro (launcher directly, `--format json`, full log in
  `evidence/tests/t013-fix08-rereview-cli-repro.log`):

  | command | status | effects / unknowns (span) |
  |---|---|---|
  | `grep --file=.. foo.txt` | PARTIAL_UNKNOWN | READ foo.txt file/exact/known 15-22; UNKNOWN dotdot-target 12-14 (DOTDOT_TARGET 12-14); no EXEC |
  | `grep -f.. foo.txt` | PARTIAL_UNKNOWN | READ foo.txt 10-17; UNKNOWN dotdot-target 7-9; no EXEC |
  | `grep -f .. foo.txt` | PARTIAL_UNKNOWN | READ foo.txt 11-18; UNKNOWN dotdot-target 8-10; no EXEC, no STDIN |
  | `cat ..` | PARTIAL_UNKNOWN | UNKNOWN dotdot-target 4-6; no READ, no EXEC |
  | `rm -rf ..` | COMPLETE_WITHIN_SUBSET | DELETE `..` directory/directory/possible 7-9; EXEC rm 0-2 |

  (One false start: the first CLI loop passed the command as a bare subcommand and
  got usage exit 2; re-ran with the correct `analyze --shell bash --command …`
  form. The log file holds the corrected run plus the §2 controls.)

## Findings register

- **P2** — Merged F-09 header paragraph, `src/rules/bash.ts` ~line 55: the retained
  sentence "`rmdir`'s target … is therefore always directory/directory with
  `resolvePath`'s certainty" is stale post-FIX-07; code and tests say `possible`.
  It contradicts the paragraph's own first sentence. Comment-only; fix by
  rewording to "likewise reports possible".
- **P3** — `src/rules/bash.ts` line 53: literal `\u2014` escape text in the comment
  instead of an em dash. Cosmetic; replace with `—`.

## Recommendation

Mergeable as-is on behaviour; fold the two one-line comment fixes in before or
immediately after merge (no re-review of behaviour needed — neither touches code).
