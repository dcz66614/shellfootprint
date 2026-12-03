# ADR-001 — `analyzeCommand` must be asynchronous

- **Status:** Decided (T008 construction; to be confirmed by the merge coordinator at review)
- **Date:** 2026-12-01
- **Project:** P036 ShellFootprint (SPEC 1.0.0)
- **Context:** IMPLEMENTATION_PLAN.md §5.3 / PROJECT_BOOK.md §7.3 freeze the core entry point as a synchronous function, `analyzeCommand(input: AnalyzeInput): AnalysisReport`, and `src/core/types.ts` (T002) freezes the matching `AnalyzeCommand` type as `(input) => AnalysisReport`.

## Problem

The PowerShell half of the pipeline cannot be driven synchronously:

- `tree-sitter-pwsh` 0.38.1 is ESM-only (top-level await); the T004 adapter loads it with a dynamic `import()` and therefore `parsePowershell` is `async` (see `fixtures/ORACLE_INDEX.md`, "T001 约束").
- The T007 rules build on it, so `analyzePowershell` is `async` and returns `Promise<PwshRuleResult>`.
- There is no synchronous way to obtain a PowerShell result from a synchronous `analyzeCommand`: Node has no blocking wait for a promise, and no `deasync`-style helper is in the frozen dependency lock.

A synchronous entry point can therefore only serve Bash. Shipping two entry points (sync Bash + async PowerShell) would violate PROJECT_BOOK.md §7.3 ("CLI, HTTP API and UI all share this one function") and split the fail-closed status logic across two call sites.

## Decision

Make the single core entry point asynchronous:

```ts
export type AnalyzeCommand = (input: AnalyzeInput) => Promise<AnalysisReport>;
```

- `src/core/analyze.ts` implements `analyzeCommand` as `async`, awaiting the PowerShell path and the (synchronous) Bash path alike.
- `src/core/types.ts` is updated to the async signature only. Nothing else in the frozen types changes: `AnalyzeInput`, `AnalysisReport`, `EffectRecord`, `UnknownRecord`, `REPORT_SCHEMA` (`shellfootprint.report/v1`) and the status/effect vocabularies are untouched.
- The report schema itself is unchanged; this ADR is not a schema change.

## Alternatives considered

1. **Keep `analyzeCommand` sync and add a second async entry point for PowerShell.** Rejected: two entry points means two status derivations and two aggregation paths; the fail-closed invariant ("unknown nodes cannot be filtered; status is fail-closed only") would have to be maintained twice, and T009/T010/T011 would have to choose per shell.
2. **Block on the promise (busy-wait / a sync FFI wait).** Rejected: no such primitive exists in the locked dependencies, and blocking the event loop for a parse contradicts the local-server design (T010).
3. **Replace the PowerShell parser with a synchronously loadable build (WASM).** Rejected for T008: S0 froze the native `tree-sitter-pwsh` binding, the WASM alternative was explicitly not enabled and has no ADR; swapping parsers inside the aggregation task would be a scope change with its own re-validation, not an aggregation fix.
4. **Defer PowerShell to a later task and ship Bash-only aggregation.** Rejected: T008's card is "merge the effects of both shells"; a Bash-only `analyzeCommand` would not meet the task's completion definition.

## Impact

- **Callers:** T009 (CLI), T010 (HTTP API) and T011 (UI) must `await analyzeCommand(...)`. All three are async-capable (CLI top-level await / request handlers / event handlers); no caller contract outside the async boundary is affected.
- **Determinism:** unchanged — same version + same input still yields a deterministically equivalent effect set. The async boundary adds no input-dependent behaviour.
- **Tests:** `tests/report/` awaits `analyzeCommand` throughout.
- **Frozen spec text:** PROJECT_BOOK.md §7.3 still shows the synchronous signature in the frozen book. The book itself is not edited in this worktree (it lives outside the T008 file ownership). The proposed amendment for the coordinator to apply to the frozen book at merge is, verbatim:

  ```ts
  analyzeCommand(input: AnalyzeInput): Promise<AnalysisReport>
  ```

  with the note: "asynchronous because the PowerShell parser (`tree-sitter-pwsh`, ESM-only) loads via dynamic `import()`; see ADR-001. The report schema is unchanged."

## Consequences if this ADR were rejected

Per the T008 card's failure fallback ("schema conflict: stop integration, submit ADR"): integration stops, only this ADR and a status analysis are delivered, and no async workaround is smuggled in. That fallback was not needed: the async decision is contained (one type line + one function) and does not widen any frozen type.
