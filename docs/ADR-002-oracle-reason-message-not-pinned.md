# ADR-002 — Effect `reason` and unknown `message` are engine-owned human-readable text, not pinned Oracle fields

- **Status:** Decided (T008 review fix FIX1, following independent review R1 finding F-03)
- **Date:** 2026-12-01
- **Project:** P036 ShellFootprint (SPEC 1.0.0)
- **Context:** T008's Oracle comparison test (`tests/report/oracle.test.ts`) was named "fixture %s matches the frozen oracle" while excluding two frozen Oracle fields — effect `reason` and unknown `message` — from the comparison. Independent review R1 compared those fields in full and found real divergences. This ADR records the decision the review forced (option (b) of the review's two options) and discloses the divergences instead of silently dropping them.

## Decision

The pinned Oracle comparison covers, per fixture:

- `status`, `commandSha256`;
- effects: `id` (normalised `<id>-e<n>` → `e<n>`), `kind`, `target`, `targetKind`, `scope`, `certainty`, `outsideWorkspace`, `ruleId`, and the full `sourceSpan`;
- unknowns: `reasonCode` and the full `sourceSpan`;
- report-level fields asserted separately: `schema`, `shell`, `platform`, `cwd`, `notExecuted`, and that `limitations` is non-empty with the standing disclaimer first;
- every report passes `validateReport`.

Effect `reason` and unknown `message` are **not pinned**. They are engine-owned human-readable text: the T006/T007 rules modules produce them, T008 must not modify the rules, and no T008 test asserts their content beyond non-empty. The Oracle comparison test's name and header comment now say this explicitly ("pinned structural fields"), and this ADR is the formal record of the narrowing.

## Disclosure: measured divergences (review R1, independently re-verified in the fix session)

A full per-item comparison of `reason` / `message` against `fixtures/expected/` over all 60 fixtures, run through `analyzeCommand`:

- **Effect `reason`: 15 of 111 differ** (structure fields all match).
- **Unknown `message`: 9 of 24 differ** (reasonCode and span all match).

All 24 are wording differences with no semantic divergence in the pinned fields (targets, kinds, spans, and reason codes are identical). Grouped by cause:

### Interpreter name generalised (10)

The engine writes a generic "interpreter inline code" sentence; the Oracle names the interpreter.

- SF-B-06 e2 / u0, SF-U-04 e2 / u0 (`node -e`), SF-U-05 e2 / u0 (`bash -c`), SF-U-15 e2 / u0, SF-U-16 e4 / u0: Oracle "`python3 -c` / `node -e` / `bash -c` runs inline code…", report "interpreter inline code runs here…". SF-U-15's variant names the command-substitution source: Oracle "`python3 -c` runs code supplied by command substitution…", report the same generic sentence.

### Redirection wording (4)

- SF-B-13 e1: Oracle "input redirection reads rows.csv", report "input redirection reads data/rows.csv" (target path itself matches; only the reason text differs).
- SF-B-13 e2: Oracle "stderr redirection writes wc.err", report "output redirection creates or truncates logs/wc.err" — the report's wording calls a stderr redirection an output redirection (target path itself matches).
- SF-B-14 e1: Oracle "append redirection writes run.log", report "output redirection creates or truncates logs/run.log".
- SF-B-15 e3: Oracle "output redirection creates combined.txt", report "output redirection creates or truncates combined.txt".

### Generic instead of command-specific wording (4)

- SF-B-04 e1: Oracle "`rm -rf` removes ../outside…", report "`rm -r` removes …" (drops the `-f`).
- SF-B-08 e1: Oracle "`grep -r` reads files under src/", report "`grep -r` reads files under the directory argument".
- SF-B-16 e1: Oracle "after `cd ./subdir`, notes.txt resolves under subdir/", report "cat reads the file argument".
- SF-B-20 e2: Oracle "tee writes copy.txt", report "tee writes the file argument".

### Unresolved-variable message wording (3)

- SF-U-07 u0, SF-U-08 u0: Oracle "$VAR is not in the variable snapshot, so the path cannot be resolved", report "…so the read target cannot be resolved". SF-U-08 e1 differs the same way ("…the analyser never reads the host environment" vs "…so the read target cannot be resolved").

### Command-substitution wording (2)

- SF-U-15 e3 / u1: Oracle "command substitution output is dynamic( and cannot be determined statically / ; its content cannot be determined statically)", report "command substitution $(...) cannot be evaluated statically".

### Lost specific parse-error cause (1 — the most material)

- SF-U-11 u0: Oracle "unclosed double quote; the command boundary cannot be recovered", report "the command could not be parsed; the command boundary cannot be recovered". The specific cause (unclosed double quote) is lost to the user; the report only says parsing failed.

## Why not align the engine text now (review option (a))

Aligning the text means changing the T006/T007 rules modules (`src/rules/bash.ts`, `src/rules/powershell.ts`) and their pinned fixture tests (e.g. T006's own `tests/semantics/bash.test.ts` pins `rm -r removes tmp`, the opposite of the Oracle text). That is a rules change with its own re-validation, outside T008's file ownership and outside this fix. It is recorded below as follow-up work instead of being smuggled into an aggregation fix.

## Consequences

- `tests/report/oracle.test.ts` no longer claims a full comparison; its name, header, and inline comments state the pinned set, and `reason` / `message` are asserted non-empty only.
- The Oracle fixtures themselves are unchanged: `fixtures/expected/` still records the specific wording, so a future rules task can align against it without re-deriving anything.
- `scripts/verify-oracle.ts` and `tests/fixtures/fixtures-schema.test.ts` were already structure-only (non-empty reason/message); this ADR aligns T008's test with that existing practice instead of inventing a new one.
- Consumers must not treat report `reason` / `message` text as a stable contract: only the pinned structural fields (and the `reasonCode` vocabulary) are stable across engine revisions.

## Follow-up work (not done here; needs a rules task)

Align the T006/T007 engine `reason` / `message` text with the frozen Oracle, then re-pin the two fields in the Oracle comparison test. Items, in the order the review ranked them:

1. **SF-U-11** — surface the specific parse-error cause in the Bash engine's PARSE_ERROR message instead of the generic "the command could not be parsed".
2. **SF-B-13 e2** — the stderr-redirection reason must say stderr, not output redirection.
3. **Interpreter naming** — name the interpreter (`python3 -c`, `node -e`, `bash -c`) in the inline-code reason/message instead of the generic "interpreter inline code" sentence (SF-B-06, SF-U-04, SF-U-05, SF-U-15, SF-U-16).
4. **Remaining wording** — `rm -rf` (SF-B-04), redirection target naming (SF-B-13 e1, SF-B-14, SF-B-15), command-specific reasons (SF-B-08, SF-B-16, SF-B-20), unresolved-variable phrasing (SF-U-07, SF-U-08), command-substitution phrasing (SF-U-15).
5. When that lands, update this ADR (status: superseded for the pin set) and restore full-field comparison in `tests/report/oracle.test.ts`.
