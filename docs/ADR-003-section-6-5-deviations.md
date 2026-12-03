# ADR-003 — Two §6.5 deviations are recorded, not silently kept: package install and `git` subcommand coverage

- **Status:** Decided (T013 preconditions, closing REVIEW_PACK_01.md T013-P2-21)
- **Date:** 2026-12-01
- **Project:** P036 ShellFootprint (SPEC 1.0.0)
- **Context:** PROJECT_BOOK.md §6.5 ("有限语义规则") sketches the effect shapes for package install and for `git`. The T006 Bash rules module (`src/rules/bash.ts`, module header lines 66–78) deliberately deviates from both sketches, calls the deviations "fail-closed judgements", and says they are "to be recorded in an ADR at T008 integration". T008 shipped ADR-001 and ADR-002 only; this ADR was never written. T013 independent review (REVIEW_PACK_01.md T013-P2-21) found the gap and required it closed before T014 — either by this ADR or by aligning the implementation. This ADR takes the first branch: record the deviation with reasons. Aligning the implementation is a rules change and is recorded below as follow-up work instead.

## Deviation (a): package install is EXEC + UNKNOWN, not NETWORK + WRITE

The book's §6.5 table says `npm`/`pnpm`/`yarn`/`pip` install is NETWORK + WRITE. The engine reports, for `npm install foo`, only `EXEC npm` plus one UNKNOWN — but the reason code differs per shell (verified live on the T013 candidate commit, CLI probes, 2026-12-01; status `PARTIAL_UNKNOWN` in both): Bash emits `PACKAGE_INSTALL` ("npm install fetches and writes packages; the registry address and installed files are not modelled", `src/rules/bash.ts` install branch); PowerShell emits the generic `NPM_COMMAND` ("npm runs a package command whose side effects are not modelled", `src/rules/powershell.ts` `handlePackageManager`, which does not distinguish install from any other subcommand — `pip install` would be `PIP_COMMAND`). The shape is the same (EXEC + one UNKNOWN); only the code differs.

Reasons the book's shape is not implemented:

1. **The installed file set can never be named from the command text, and the registry usually cannot either — but not always.** A WRITE effect needs a target (the installed file set), which comes from the resolved package contents and is never in the command text. A NETWORK effect needs a target (the registry address); in the common form (`npm install foo`) it comes from config (`.npmrc`, environment, lockfile), which the engine never reads — so no NETWORK target can be named. **Qualification (found in review):** in two spellings the network target *is* determinable from the text — `npm install foo --registry <URL>` names the registry, and `npm install <URL>.tgz` names the download URL — yet the engine still reports UNKNOWN `PACKAGE_INSTALL` for both (verified live, 2026-12-01). The engine does not model registry resolution at all: it treats install as one opaque step, so even determinable targets are not reported. The deviation is therefore wider than "cannot name a target": the install step is unmodelled as a whole. What saves the deviation from being a false claim is its direction — it reports UNKNOWN rather than fabricating a target — but the honest statement is that the engine *does not model* install, not that install *cannot be modelled*. Fabricating a NETWORK target (e.g. "registry.npmjs.org") or a WRITE target (e.g. `node_modules/`) for the common form would still violate PROJECT_BOOK.md §6.6 condition 3 ("all effect targets resolvable under the known cwd/variable snapshot"), so the status must not be COMPLETE with those effects.
2. **Install is not unconditionally network or write.** A cached install, `--offline`, `--dry-run`, `--package-lock-only`, or a failed resolve may touch neither the network nor the disk. Claiming NETWORK + WRITE as known effects would over-report in those cases. EXEC + UNKNOWN says exactly what is known (a package manager started) and what is not (what it fetched and wrote).
3. **The direction is fail-closed.** The deviation under-reports known-shape effects and marks the command PARTIAL_UNKNOWN; it never reports a known effect that did not happen, and it never lets an install pass as COMPLETE.

## Deviation (b): Bash models only `git status` and `git clone`; PowerShell models more

The book's §6.5 table says `git` status/diff/log/show are READ and clone/fetch/pull/push are NETWORK plus local effects. The Bash rules model only `status` (READ `.` + EXEC) and `clone` — and `clone` only in its two-argument form (NETWORK + WRITE + EXEC, COMPLETE); the one-argument form (`git clone <url>`, no target directory) is NETWORK + EXEC + UNKNOWN `GIT_CLONE_TARGET` (`PARTIAL_UNKNOWN`, verified live 2026-12-01: "git clone was given no target directory; the checkout location…"). Every other subcommand is EXEC plus UNKNOWN `GIT_SUBCOMMAND` (`src/rules/bash.ts:74–78`, `handleGit`). The PowerShell side's `clone` does not reach the Bash two-argument shape either: one- and two-argument probes both stayed `PARTIAL_UNKNOWN` with UNKNOWN `UNKNOWN_CWD` (verified live 2026-12-01, including an absolute target path) — a further cross-shell asymmetry, recorded here, not resolved here. The PowerShell rules (`src/rules/powershell.ts`, `handleGit`) model `status`/`diff`/`log`/`show` as READ `.` + EXEC. Verified live on the T013 candidate commit (CLI probes, 2026-12-01):

- Bash `git diff HEAD` → `PARTIAL_UNKNOWN`, effects `[EXEC git, UNKNOWN]`, unknowns `[GIT_SUBCOMMAND]`.
- PowerShell `git diff HEAD` → `COMPLETE_WITHIN_SUBSET`, effects `[READ ".", EXEC git]`, unknowns `[]`.

The same command therefore gets a different conclusion per shell. This is a real cross-shell inconsistency, and it is disclosed here rather than hidden:

1. **The Bash side is fail-closed.** An unmodelled `git diff` is reported as unknown, never as a known READ of a target it did not read. The gap costs coverage (a read-only diff is not credited as READ), not soundness.
2. **The PowerShell side is the wider model, not the wrong one.** `git diff` does read the working tree; READ `.` (directory, possible) + EXEC is a defensible shape and matches the book. The inconsistency is that Bash has not caught up, not that PowerShell over-claims.
3. **Why Bash was not aligned in T006:** the T006 card froze the Bash git surface at status/clone (the plan §6 T006 card names the git rules but pins no subcommand list); extending it is a rules change with its own fixture and Oracle re-validation, not a documentation fix. T013-FIX-14 covers the adjacent gap (`git -C` / `--git-dir` unmodelled) but not this subcommand-coverage gap.

## Decision

Both deviations stand as documented, fail-closed behaviour for this release:

- Package install stays EXEC + one UNKNOWN in both shells (Bash: `PACKAGE_INSTALL`; PowerShell: the generic `NPM_COMMAND`). No NETWORK or WRITE target is fabricated.
- Bash `git` stays status/clone-only; all other subcommands stay EXEC + UNKNOWN `GIT_SUBCOMMAND`. PowerShell `git` keeps its wider read-subcommand model (status/diff/log/show → READ `.` + EXEC).
- The cross-shell inconsistency for `git diff`/`log`/`show` is a known limitation, recorded here and in the report `limitations` text via this ADR's reference (not silently normalised by downgrading PowerShell to UNKNOWN, which would discard a correct READ).

## Alternatives considered

1. **Align the implementation to the book (NETWORK + WRITE for install; Bash git diff/log/show as READ).** Rejected for this task: it is a rules change (T006/T007 modules + fixtures + Oracle re-validation), outside this precondition task's file ownership, which forbids touching business implementation. It is recorded as follow-up work below.
2. **Align the book to the implementation (rewrite §6.5).** Rejected: the frozen book (SPEC 1.0.0) is not edited by task work; deviations from a frozen spec are recorded in ADRs, and the book text stays as the statement of intent for a future rules task.
3. **Downgrade PowerShell `git` to UNKNOWN to match Bash.** Rejected: it would delete a correct READ to buy cosmetic consistency, and the direction of the change (removing a known effect) contradicts the project's fail-closed-but-complete-where-known aim.

## Impact

- **Reports:** `npm install foo` and Bash `git diff`/`log`/`show`/`fetch`/`pull`/`push` stay `PARTIAL_UNKNOWN` with the UNKNOWN reason codes above. No report text changes.
- **Tests:** no test changes. The existing semantic tests pin the current shapes; a future alignment task must flip them deliberately, not as a side effect of this ADR.
- **T014:** this closes REVIEW_REPORT.md precondition 2 (P2-21). The P2-21 entry in REVIEW_PACK_01.md is now "ADR recorded", not "gap open".

## Follow-up work (not done here; needs a rules task)

1. **Package install modelling:** if a future task models the registry address (from a declared registry, not the host environment) and the installed file set (from lockfile-declared package contents), install can graduate to NETWORK + WRITE with named targets. Until both targets are nameable, the UNKNOWN stays.
2. **Bash `git` subcommand coverage:** extend `handleGit` to diff/log/show (READ `.` + EXEC, matching PowerShell and the book) and fetch/pull/push (NETWORK + local effects), with per-subcommand fixtures and Oracle re-validation. This also closes the cross-shell inconsistency documented here.
3. When either lands, update this ADR (status: superseded for that deviation) and update the §6.5 table's reading in the next spec revision.
