# ADR-004 — Quoted tildes are literal filenames: `" ~/x"`, `"~/x"` and `'~/x'` all resolve literally

- **Status:** Decided (T013 preconditions, ruling on REVIEW_PACK_01.md T013-P2-03 and the registered P2-3 entry)
- **Date:** 2026-12-01
- **Project:** P036 ShellFootprint (SPEC 1.0.0)
- **Context:** Two entries describe the same tilde question from opposite sides and disagree with each other:
  - Registered P2-3 (T012, `METRICS_REPORT.md` §5): `cat " ~/x"` — a leading space lets the word slip past the tilde check, so the engine reports `COMPLETE` with `READ " ~/x"`. T012 recorded this as defensible (tilde expands only at the start of an unquoted word) and left it for the spec side to rule on.
  - T013-P2-03 (REVIEW_PACK_01.md): `cat "~/x"` and `cat '~/x'` report `PARTIAL_UNKNOWN` + `UNRESOLVED_TILDE`. The review notes the real shell behaviour (a quoted `~` never expands; it is a literal file `~/x`) and says the two cases differ by only a leading space while the engine treats them oppositely. It recommends ruling both as literal, together with P2-3.
- Verified live on the T013 candidate commit (CLI probes, 2026-12-01): `cat " ~/x"` → `COMPLETE_WITHIN_SUBSET`, `[READ " ~/x", EXEC cat]`; `cat "~/x"` → `PARTIAL_UNKNOWN`, `[UNKNOWN]`, unknowns `[UNRESOLVED_TILDE]`; `cat '~/x'` → same as `"~/x"`. The asymmetry is real, and its root is `src/paths/resolve.ts:430`: the tilde check (`isTildePath`, `resolve.ts:143–145`, `text.startsWith("~")`) runs on the de-quoted text, so it cannot tell a quoted tilde from an unquoted one.

## Decision

**Both cases are literal filenames. A tilde expands only at the start of an unquoted word; everywhere else it is an ordinary character.**

- `" ~/x"` is a literal file whose name starts with a space: ` ~/x`. The current `COMPLETE` + `READ " ~/x"` verdict is correct and stays.
- `"~/x"` and `'~/x'` are literal files named `~/x`. The current `PARTIAL_UNKNOWN` + `UNRESOLVED_TILDE` verdict is wrong in the fail-closed direction: it is conservative (it never claims a known effect that did not happen), but it withholds a known READ for a statically known literal target, and it contradicts the `" ~/x"` verdict for no semantic reason.
- The two cases must be treated identically: **literal**. Quoting is the signal — a tilde inside any quotes (single or double) never expands, and a tilde that is not the first character of the word (a leading space, a leading `/`, or any other prefix) never expands either.

Grounding (POSIX shell, `tilde expansion`): the `~` is expanded only when it is the first character of an unquoted word (or follows `:` in an assignment value, or `=` after a variable name — none of which apply to a bare command argument). Inside single or double quotes, no tilde expansion happens at all. A word whose first character is a space is not a tilde word at all.

This ruling is Bash-only. An earlier draft of this ADR claimed PowerShell has no tilde expansion and already treats `~` literally; that is wrong on both counts and is struck here. Verified live (CLI probes, 2026-12-01): PowerShell `Get-Content ~/x`, `Get-Content ~` and `Get-Content "~/x"` all report `PARTIAL_UNKNOWN` + `UNRESOLVED_TILDE` — the shared path resolver (`src/paths/resolve.ts:430`) applies the tilde check to PowerShell input as well. And real PowerShell does expand a leading `~` to the home directory (it is not an ordinary path character there). PowerShell tilde semantics — expand-to-home vs literal vs UNKNOWN — are therefore a separate ruling, left for T013-FIX-01 to make when it touches the shared tilde check; this ADR must not be read as deciding the PowerShell side, and FIX-01 must not assume PowerShell is already literal.

## Consequences

- **Behaviour change required (not made here):** `cat "~/x"` and `cat '~/x'` must become `COMPLETE` with `READ "~/x"` (file/exact, literal), matching `cat " ~/x"`. The fix point is the tilde check in `src/paths/resolve.ts` (it must see whether the tilde was quoted, not just the de-quoted text) — this is the "verbatim flag" work already tasked as T013-FIX-01 (P0-01 + P2-01/02/03 verbatim family). That fix task now has its ruling: implement literal, do not implement "always UNKNOWN". This ADR does not change the implementation itself; the interim behaviour (PARTIAL_UNKNOWN for quoted tildes) stays until FIX-01 lands, and it is fail-closed, not false-complete, so nothing ships a wrong known effect in the meantime.
- **Tests:** FIX-01 must add regression samples for all three spellings (`" ~/x"`, `"~/x"`, `'~/x'`) and flip the T013-P2-03 pin; the P2-3 entry in `METRICS_REPORT.md` §5 is superseded by this ruling (see the amendment note added there by T013-PRECOND).
- **No status change for `" ~/x"`:** its COMPLETE verdict was already correct and needs no fix.

## Alternatives considered

1. **Rule both as UNKNOWN (keep `UNRESOLVED_TILDE` for all three).** Rejected: it would knowingly keep a wrong conservative verdict for two spellings whose correct answer is statically known, and it would enshrine the inconsistency (a leading space changing the verdict) instead of resolving it.
2. **Rule `"~/x"` literal but `" ~/x"` UNKNOWN.** Rejected: backwards — the leading-space word is the one that is unambiguously literal (its first character is a space, so no expansion rule can ever apply to it).
3. **Treat `~` as the home directory (expand it).** Rejected: the home directory is not in the variable snapshot and the engine never reads the host environment (PROJECT_BOOK.md §7.1); expanding would fabricate a target. The literal reading needs no host knowledge at all.

## Impact

- **T013-P2-03:** closed by ruling (implementation pending in T013-FIX-01). **P2-3:** closed by ruling (its COMPLETE verdict is confirmed correct). Both entries are now "ruled literal", not "awaiting ruling".
- **REVIEW_REPORT.md precondition 3:** closed — see the closure record added there by T013-PRECOND.
