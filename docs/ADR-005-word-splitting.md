# ADR-005 — Unquoted variable expansions that would word-split are UNKNOWN (P1-06 ruling)

- **Status:** Decided (T013-FIX-12, ruling on REVIEW_PACK_01.md T013-P1-06)
- **Date:** 2026-12-01
- **Project:** P036 ShellFootprint (SPEC 1.0.0)
- **Context:** `cat $V` with the snapshot value V=`"a b"` reports `COMPLETE_WITHIN_SUBSET` with a single `READ "a b"` (file/exact/known). The real shell field-splits an unquoted expansion, so `cat` receives two arguments (`a` and `b`) and reads two files — the reported single file `"a b"` is never read. The frozen spec (PROJECT_BOOK §6.3/§6.4) never mentions word splitting, so the fix needs a ruling. Verified live on the T013 base commit (CLI probes, 2026-12-01): `cat $V` (V=`"a b"`) → `COMPLETE`, `READ "a b"`; V=`"a b c"` → same single-target shape; V=`"*.txt"` (unquoted) → `pattern/possible`, which the review confirms is correct; `cat "$V"` (V=`"a b"`) → single `READ "a b"`, also correct — quoting suppresses splitting.
- **Why the ruling is implementable now:** the FIX-01 verbatim/quoted tracking (base e345a7c) is what makes the distinction possible. The resolve layer now knows whether the word was quoted: `cat $V` arrives with `quoted=false`, `cat "$V"` with `quoted=true`, `cat '$V'` with `verbatim=true`. Without that provenance the guard would have to apply to quoted text too (wrong) or to nothing at all. The same tracking also protects the neighbouring cases: an escaped space (`cat a\ b`) is sentinel-encoded before expansion, so it never looks like a split; a glob from an unquoted expansion (`$V`, V=`"*.txt"`) still resolves as pattern/possible, because the split check runs on fields and a single field keeps its glob.

## Decision

**Branch (b): mark UNKNOWN. The unquoted expansion of a snapshot value that field-splits into two or more words yields `UNQUOTED_WORD_SPLIT` (new `PathUnknownReason`), status `PARTIAL_UNKNOWN`, no effect — never a guessed single target.**

- **Bash only.** Only Bash does word splitting. PowerShell passes an unquoted `$V` as one string, so `Get-Content $V` with V=`"a b"` genuinely reads one file `"a b"` and stays `COMPLETE` with a single READ. The guard is gated on `shell === "bash"`.
- **Quoted/verbatim text never splits.** `"$V"` (V=`"a b"`) stays a single `READ "a b"` (file/exact/known); `'$V'` stays `LITERAL_DOLLAR`. Only unquoted expansions are examined, and only when a variable actually resolved — a literal argument keeps its text verbatim, so direct callers passing `"a b"` are unaffected.
- **Fields are default-IFS fields.** Splitting is on space/tab/newline runs; leading/trailing IFS whitespace drops out, so a value that leaves exactly one word resolves to that word: V=`"a "` reads `a` (the shell drops the trailing separator), not a file called `"a "`. A value that is only whitespace leaves no word and falls through to the existing empty-path `INVALID_PATH`. A value that leaves two or more words is UNKNOWN, including `*.txt *.log` (two patterns are still two words) and prefixes such as `$V/x` (V=`"a b"` → words `a`, `b/x`).
- **The same guard applies to `cd`.** `cd $V` with V=`"a b"` is a two-argument `cd`, which errors, so the cwd becomes indeterminate instead of moving to a bogus `a b` directory; `cd "$V"` still moves into `a b`. At the rules layer the cd failure surfaces as the existing generic `UNKNOWN_CWD` (Bash `handleCd` only distinguishes unresolved variables from other failures); the split itself is the resolve-layer cause.
- **No variable values in messages.** The UNKNOWN message names only the variable (`the unquoted expansion of $V contains whitespace, …`), never its value.

## Consequences

- **Behaviour change:** `cat $V` (V=`"a b"` / `"a b c"`) becomes `PARTIAL_UNKNOWN` + `UNQUOTED_WORD_SPLIT`, with no READ effect. This is fail-closed in the §6.3 sense: the report no longer claims a known effect that did not happen. It under-reports rather than over-reports — the real shell reads two files and we report neither — which is the safe direction for a static analyser that cannot yet emit several effects from one operand.
- **Unchanged:** `cat $V` (V=`"*.txt"`) stays `pattern/possible`; `cat "$V"` (V=`"a b"`) stays a single known READ; `cat $V` (V=`"sub/x"`, V=`"a "`) stays a single known READ (of `sub/x`, of `a`); PowerShell `$V` (V=`"a b"`) stays a single known READ.
- **New reason code plumbing:** `UNQUOTED_WORD_SPLIT` is a new `PathUnknownReason` in `src/paths/resolve.ts`. The report layer forces `PARTIAL_UNKNOWN` for unlisted codes by documented default (`src/core/report.ts`), so no report change is needed. The Bash rules layer maps unknown codes through `UNKNOWN_RULE_BY_REASON` with a generic `unknown.unresolved-path` fallback, so the effect's `ruleId` for this code is that fallback while the UNKNOWN record itself carries the precise `UNQUOTED_WORD_SPLIT` code and message; the PowerShell layer derives its ruleId from the code generically (`unknown.unquoted-word-split`), though PowerShell never emits this code. Adding a dedicated Bash ruleId mapping is a rules-layer change, out of scope for FIX-12.
- **Tests:** regression samples in `tests/paths/resolve.test.ts` (resolver level, both shells), `tests/paths/cwd.test.ts` (`applyCd`), `tests/semantics/bash.test.ts` (end-to-end `cat`/`cd`), and `tests/semantics/powershell.test.ts` (no-split control). CLI re-verification is recorded in `evidence/tests/t013-fix12-cli-probes.log`.

## Alternatives considered

1. **(a) Split into multiple targets.** The more faithful model: `cat $V` (V=`"a b"`) would emit `READ a` + `READ b`. Rejected for this task, not on merit: the path API resolves one argument to at most one `PathResolution`, and every rules-layer call site assumes one operand → one effect (including EXEC suppression and span handling); emitting several effects from one operand needs a new multi-target API plus fan-out at each call site, in `src/rules/bash.ts` / `src/rules/powershell.ts`, which FIX-12 may not touch (its file scope is `src/paths/resolve.ts` + `src/paths/variables.ts` + tests). The split model is recorded here as deferred future work; until then UNKNOWN is the fail-closed placeholder, and it must be revisited — not silently kept — if the engine ever gains multi-target operands. Note the `cd` asymmetry this alternative would also have to solve: `cd $V` with two words is an error, not two directory moves, so a split model cannot treat every operand uniformly.
2. **Keep reporting the single target `"a b"`.** Rejected: it is the false-complete the review found — a known/exact READ of a file the command never reads.
3. **Mark UNKNOWN for every value containing whitespace, including quoted ones.** Rejected: `"$V"` (V=`"a b"`) genuinely reads one file; the FIX-01 quoting flags exist precisely to avoid this over-conservatism.

## Known limitation (mixed quoting)

The quoting flags are whole-argument: a concatenation such as `"$V"x` arrives with `quoted=false` (not every part is quoted), so with V=`"a b"` it is reported `UNQUOTED_WORD_SPLIT` although the real shell reads one word (`"a bx"` — the quoted part suppresses splitting for the whole word). This is conservative (fail-closed) and matches how the same whole-arg granularity already treats mixed-quote globs (P2-01 family); resolving it would need per-part quoting threaded into `ResolveOptions`, which is a rules-layer change outside FIX-12. Fully-quoted arguments are unaffected.

## Impact

- **T013-P1-06:** closed by ruling + implementation in T013-FIX-12. **T013-P1-02** (bare UNC) is fixed in the same task but needs no ruling: it is a straight `INVALID_PATH` fail-closed fix, not a spec gap.
- **REVIEW_PACK_01.md:** P1-06 is the last open spec-ruling item from the review pack's P1 list (P2-3/tilde was ruled in ADR-004, §6.5 deviations in ADR-003).
