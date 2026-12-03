/**
 * T012 compute-metrics — P036 §11 acceptance metrics (P036).
 *
 * Run: `node --no-warnings --experimental-transform-types scripts/compute-metrics.ts`
 * (no build step, no new package.json script needed).
 *
 * NOTE on the run command: a bare `node scripts/compute-metrics.ts`
 * cannot work in this repo, and this is not a guess — it was verified
 * above (ERR_MODULE_NOT_FOUND for `src/core/analyze.js`) and is the
 * same fact `bin/shellfootprint.js` documents (verified 2026-12-01 on
 * this Node v24.22.1): Node 24 type stripping resolves only explicit
 * `.ts` specifiers, while the frozen core imports its siblings as
 * `*.js` (`moduleResolution: bundler` style), and `src/rules/bash.ts`
 * uses non-erasable syntax (constructor parameter properties) that
 * strip-only mode rejects. So this script follows the established
 * T009 CLI pattern exactly: it registers `bin/ts-resolve-hooks.mjs`
 * (remaps relative `.js` -> sibling `.ts`) and then dynamically
 * imports `src/core/analyze.js`, under `--experimental-transform-types`.
 *
 * Reads the 60 frozen fixtures, calls the single core entry point
 * `analyzeCommand` (ADR-001: async, must be awaited; cwd and variables
 * come from each command fixture), and compares the actual report
 * against `fixtures/expected/<ID>.json`.
 *
 * Comparison scope (book §11 / ADR-002): effect sets are compared on
 * kind + target + targetKind + scope only; effect `reason` and unknown
 * `message` text are NOT pinned. Status and commandSha256 are compared
 * exactly; unknown entries are compared on reasonCode + sourceSpan.
 *
 * Gates (PROJECT_BOOK §11, plan §7.2) — exit 0 only when ALL pass:
 * - §11.1 macro-F1 >= 0.90 over the five identifiable effect kinds
 *   (READ / WRITE / DELETE / NETWORK / EXEC) on the 40 supported
 *   fixtures (SF-B-01..20 + SF-P-01..20), multi-label per-kind
 *   precision/recall/F1 aggregated over fixtures, macro-averaged.
 *   Per-kind P/R/F1 and sample-level exact-set accuracy are recorded.
 *   F1 is only interpreted on this fixed synthetic supported subset;
 *   it is NOT a claim about arbitrary real shell commands.
 * - §11.2 all 20 unsupported/dynamic fixtures (SF-U-01..20) must
 *   report PARTIAL_UNKNOWN or PARSE_ERROR — 0 may report
 *   COMPLETE_WITHIN_SUBSET — and every unknown item must carry a
 *   source span and a reason code.
 * - §11.3 fixed fixtures are reproducible 60/60 (same version run
 *   twice, core reports identical) and a single 8 KiB command
 *   analyses at P95 <= 300 ms (warmed up, 30 timed runs; OS/CPU/Node
 *   recorded; reference VM).
 *
 * Static analysis only: this script never executes any fixture
 * command; it only feeds command strings to `analyzeCommand`.
 * Exit 1 with per-item failures otherwise.
 */
import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { cpus, arch, release, totalmem, type as osType } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import type {
  AnalysisReport,
  EffectRecord,
  UnknownRecord,
} from "../src/core/types.js";

// T009 pattern: register the `.js` -> `.ts` resolve hook BEFORE any
// project module loads, then import the core dynamically. A static
// import here would resolve before the hook exists and die with
// ERR_MODULE_NOT_FOUND (see the header note).
register("../bin/ts-resolve-hooks.mjs", import.meta.url);
const { analyzeCommand } = await import("../src/core/analyze.js");

/* ------------------------------------------------------------------ */
/* Shared helpers (also imported by tests/metrics/metrics.test.ts,    */
/* so the script and the pinned tests cannot drift apart).            */
/* ------------------------------------------------------------------ */

/** The five identifiable effect kinds of book §11.1. */
export const FIVE_KINDS = ["READ", "WRITE", "DELETE", "NETWORK", "EXEC"] as const;
export type FiveKind = (typeof FIVE_KINDS)[number];

export const SUPPORTED_PREFIXES = ["SF-B-", "SF-P-"] as const;
export const UNSUPPORTED_PREFIX = "SF-U-";

export const MACRO_F1_GATE = 0.9;
export const P95_MS_GATE = 300;
export const PERF_WARMUP_RUNS = 5;
export const PERF_TIMED_RUNS = 30;
/** Exact byte length of the synthetic latency-probe command. */
export const PROBE_BYTES = 8192;

export const BASH_CWD = "/home/example.test/workspace";
export const PWSH_CWD = "C:\\Users\\example.test\\workspace";

export interface CommandFixture {
  id: string;
  shell: "bash" | "pwsh";
  command: string;
  cwd: string;
  platform: "posix" | "windows";
  variables?: Record<string, string>;
}

export interface ExpectedFixture {
  id: string;
  shell: "bash" | "pwsh";
  status: string;
  commandSha256: string;
  effects: EffectRecord[];
  unknowns: UnknownRecord[];
}

/** Effect identity for §11.1 set comparison (ADR-002: reason not pinned). */
export function effectKey(fx: EffectRecord): string {
  return `${fx.kind}|${fx.target ?? "null"}|${fx.targetKind}|${fx.scope}`;
}

/** Multiset of effect keys (an effect kind may legitimately repeat). */
export function effectMultiset(effects: readonly EffectRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const fx of effects) {
    const key = effectKey(fx);
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}

/** True when two effect lists carry the same multiset of effect keys. */
export function sameEffectSet(
  a: readonly EffectRecord[],
  b: readonly EffectRecord[],
): boolean {
  const ma = effectMultiset(a);
  const mb = effectMultiset(b);
  if (ma.size !== mb.size) return false;
  for (const [key, count] of ma) {
    if (mb.get(key) !== count) return false;
  }
  return true;
}

export interface PerKindScores {
  kind: FiveKind;
  tp: number;
  fp: number;
  fn: number;
  support: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface MetricsResult {
  perKind: PerKindScores[];
  macroF1: number;
  exactSetAccuracy: number;
  exactSetMatches: number;
  exactSetTotal: number;
}

/**
 * Multi-label macro-F1 over the five kinds, aggregated over the
 * supported fixtures: per fixture and kind, TP is the multiset
 * overlap of predicted vs expected effect keys of that kind, FP the
 * predicted surplus, FN the expected surplus. Macro-F1 is the plain
 * mean of the five per-kind F1s (a kind with no expected and no
 * predicted effect scores F1 = 1 by the empty-set convention; every
 * kind here has support, so the convention never fires).
 */
export function computeMetrics(
  pairs: readonly { expected: ExpectedFixture; actual: AnalysisReport }[],
): MetricsResult {
  const perKind: PerKindScores[] = FIVE_KINDS.map((kind) => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let support = 0;
    for (const { expected, actual } of pairs) {
      const expKeys = effectMultiset(expected.effects.filter((fx) => fx.kind === kind));
      const actKeys = effectMultiset(actual.effects.filter((fx) => fx.kind === kind));
      for (const [key, expCount] of expKeys) {
        support += expCount;
        const actCount = actKeys.get(key) ?? 0;
        const hit = Math.min(expCount, actCount);
        tp += hit;
        fn += expCount - hit;
      }
      for (const [key, actCount] of actKeys) {
        const expCount = expKeys.get(key) ?? 0;
        fp += actCount - Math.min(expCount, actCount);
      }
    }
    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    return { kind, tp, fp, fn, support, precision, recall, f1 };
  });
  const macroF1 = perKind.reduce((sum, k) => sum + k.f1, 0) / perKind.length;
  let exactMatches = 0;
  for (const { expected, actual } of pairs) {
    if (sameEffectSet(expected.effects, actual.effects)) exactMatches += 1;
  }
  return {
    perKind,
    macroF1,
    exactSetAccuracy: pairs.length === 0 ? 0 : exactMatches / pairs.length,
    exactSetMatches: exactMatches,
    exactSetTotal: pairs.length,
  };
}

/**
 * Core report for the §11.3 repeatability comparison: everything
 * deterministic except the human-readable `reason` / `message` text
 * (ADR-002 — not pinned) and effect ids (aggregation renumbers to
 * e1..eN in engine order; the ids carry no information beyond order,
 * which the effect list order already pins).
 */
export function coreReport(report: AnalysisReport): unknown {
  return {
    schema: report.schema,
    shell: report.shell,
    platform: report.platform,
    cwd: report.cwd,
    status: report.status,
    notExecuted: report.notExecuted,
    commandSha256: report.commandSha256,
    effects: report.effects.map((fx) => ({
      kind: fx.kind,
      target: fx.target,
      targetKind: fx.targetKind,
      scope: fx.scope,
      certainty: fx.certainty,
      outsideWorkspace: fx.outsideWorkspace,
      sourceSpan: fx.sourceSpan,
      ruleId: fx.ruleId,
    })),
    unknowns: report.unknowns.map((un) => ({
      reasonCode: un.reasonCode,
      sourceSpan: un.sourceSpan,
    })),
    limitations: report.limitations,
  };
}

/** Nearest-rank percentile (P95 = ceil(0.95 * n)-th smallest, 1-based). */
export function percentile(sortedAsc: readonly number[], p: number): number {
  if (sortedAsc.length === 0) throw new Error("percentile of an empty sample");
  const rank = Math.ceil((p / 100) * sortedAsc.length);
  return sortedAsc[Math.min(rank, sortedAsc.length) - 1] as number;
}

export interface ProbeCommand {
  shell: "bash" | "pwsh";
  command: string;
  bytes: number;
}

/**
 * Deterministic 8 KiB probe command, exactly 8192 bytes, inside the
 * supported subset: `cat` / `Get-Content` over many distinct relative
 * file arguments. The final argument is length-tuned so the total is
 * exactly PROBE_BYTES; no truncation mid-token ever happens.
 */
export function buildProbeCommand(shell: "bash" | "pwsh"): ProbeCommand {
  const head = shell === "bash" ? "cat" : "Get-Content";
  const sep = shell === "bash" ? " ./f" : " .\\f";
  const tail = ".txt";
  // One regular argument is `sep + 3 digits + tail` = 11 bytes. The
  // loop stops with a remaining gap of 0..11 bytes; that gap is closed
  // by lengthening the final argument in place (inserting `x`s before
  // its `.txt`), so the total is exactly PROBE_BYTES and no token is
  // ever truncated mid-way.
  let command = head;
  let i = 0;
  while (Buffer.byteLength(command, "utf-8") + 11 < PROBE_BYTES) {
    command += `${sep}${String(i).padStart(3, "0")}${tail}`;
    i += 1;
  }
  const remaining = PROBE_BYTES - Buffer.byteLength(command, "utf-8");
  if (remaining > 0) {
    const cut = command.lastIndexOf(tail);
    command = `${command.slice(0, cut)}${"x".repeat(remaining)}${command.slice(cut)}`;
  }
  const bytes = Buffer.byteLength(command, "utf-8");
  if (bytes !== PROBE_BYTES) {
    throw new Error(`probe command is ${bytes} bytes, expected ${PROBE_BYTES}`);
  }
  return { shell, command, bytes };
}

export function environmentLine(): string {
  const cpu = cpus()[0];
  return [
    `os=${osType()} ${release()} (${arch()})`,
    `cpu=${cpu ? cpu.model : "unknown"} x${cpus().length}`,
    `mem=${Math.round(totalmem() / 1024 / 1024)} MiB`,
    `node=${process.version}`,
  ].join(" | ");
}

/* ------------------------------------------------------------------ */
/* Fixture loading                                                     */
/* ------------------------------------------------------------------ */

function loadFixtures<T>(dir: string): Map<string, T> {
  const out = new Map<string, T>();
  for (const name of readdirSync(dir).sort()) {
    const doc = JSON.parse(readFileSync(join(dir, name), "utf-8")) as T & { id: string };
    out.set(doc.id, doc);
  }
  return out;
}

async function analyseAll(
  commands: Map<string, CommandFixture>,
): Promise<Map<string, AnalysisReport>> {
  const out = new Map<string, AnalysisReport>();
  for (const [id, cmd] of [...commands.entries()].sort()) {
    out.set(
      id,
      await analyzeCommand({
        shell: cmd.shell,
        platform: cmd.platform,
        cwd: cmd.cwd,
        command: cmd.command,
        variables: cmd.variables,
      }),
    );
  }
  return out;
}

interface SpanLike {
  startByte: number;
  endByte: number;
}

function spanOk(span: SpanLike | undefined, commandBytes: number): boolean {
  return (
    span !== undefined &&
    Number.isInteger(span.startByte) &&
    Number.isInteger(span.endByte) &&
    span.startByte >= 0 &&
    span.startByte <= span.endByte &&
    span.endByte <= commandBytes
  );
}

/**
 * §11.2 per-fixture UNKNOWN gate: the report must be PARTIAL_UNKNOWN
 * or PARSE_ERROR (never COMPLETE_WITHIN_SUBSET), must carry at least
 * one unknowns[] entry, and every unknown item — each unknowns[]
 * entry and each UNKNOWN-kind effect — must carry a source span and a
 * reason code (ruleId `unknown.*` for effects). Returns the list of
 * problems; empty means the fixture passes the gate.
 */
export function unknownGateProblems(
  report: AnalysisReport,
  command: string,
): string[] {
  const problems: string[] = [];
  const cmdBytes = Buffer.byteLength(command, "utf-8");
  if (report.status === "COMPLETE_WITHIN_SUBSET") {
    problems.push(`status is COMPLETE_WITHIN_SUBSET (must be UNKNOWN/PARSE_ERROR)`);
  } else if (report.status !== "PARTIAL_UNKNOWN" && report.status !== "PARSE_ERROR") {
    problems.push(`unexpected status ${report.status}`);
  }
  if (report.unknowns.length === 0) {
    problems.push(`no unknowns[] entry`);
  }
  for (const un of report.unknowns) {
    if (typeof un.reasonCode !== "string" || un.reasonCode.length === 0) {
      problems.push(`unknown entry without reasonCode`);
    }
    if (!spanOk(un.sourceSpan, cmdBytes)) {
      problems.push(`unknown entry ${un.reasonCode} without a valid source span`);
    }
  }
  for (const fx of report.effects) {
    if (fx.kind === "UNKNOWN") {
      if (!fx.ruleId.startsWith("unknown.")) {
        problems.push(`UNKNOWN effect ${fx.id} has ruleId ${fx.ruleId} (expected unknown.*)`);
      }
      if (!spanOk(fx.sourceSpan, cmdBytes)) {
        problems.push(`UNKNOWN effect ${fx.id} without a valid source span`);
      }
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  const failures: string[] = [];
  const defects: string[] = [];
  const root = process.cwd();
  const commands = loadFixtures<CommandFixture>(join(root, "fixtures", "commands"));
  const expected = loadFixtures<ExpectedFixture>(join(root, "fixtures", "expected"));

  console.log(`compute-metrics: environment: ${environmentLine()}`);
  console.log(
    `compute-metrics: ${commands.size} command fixtures, ${expected.size} expected fixtures`,
  );
  if (commands.size !== 60 || expected.size !== 60) {
    failures.push(`expected 60 + 60 fixtures, got ${commands.size} + ${expected.size}`);
  }

  // Pass 1: analyse all 60.
  const pass1 = await analyseAll(commands);

  // ---- §11.1: macro-F1 on the 40 supported fixtures ----
  const supportedIds = [...commands.keys()]
    .filter((id) => SUPPORTED_PREFIXES.some((p) => id.startsWith(p)))
    .sort();
  const pairs = supportedIds.map((id) => ({
    id,
    expected: expected.get(id) as ExpectedFixture,
    actual: pass1.get(id) as AnalysisReport,
  }));
  const metrics = computeMetrics(pairs);
  console.log(`\n== §11.1 macro-F1 (supported subset, n=${pairs.length}) ==`);
  console.log(`kind      support   TP   FP   FN      P       R      F1`);
  for (const k of metrics.perKind) {
    console.log(
      `${k.kind.padEnd(9)} ${String(k.support).padStart(7)} ${String(k.tp).padStart(4)} ${String(k.fp).padStart(4)} ${String(k.fn).padStart(4)}  ${k.precision.toFixed(4)}  ${k.recall.toFixed(4)}  ${k.f1.toFixed(4)}`,
    );
  }
  console.log(`macro-F1: ${metrics.macroF1.toFixed(4)} (gate >= ${MACRO_F1_GATE.toFixed(2)})`);
  console.log(
    `exact-set accuracy: ${metrics.exactSetMatches}/${metrics.exactSetTotal} = ${metrics.exactSetAccuracy.toFixed(4)}`,
  );
  if (metrics.macroF1 < MACRO_F1_GATE) {
    failures.push(`macro-F1 ${metrics.macroF1.toFixed(4)} < ${MACRO_F1_GATE.toFixed(2)}`);
  }
  for (const { id, expected: exp, actual } of pairs) {
    if (actual.status !== exp.status) {
      defects.push(
        `${id}: status mismatch (expected ${exp.status}, got ${actual.status}) — command ${JSON.stringify(commands.get(id)?.command)}`,
      );
    }
    if (!sameEffectSet(exp.effects, actual.effects)) {
      const missing = [...effectMultiset(exp.effects).keys()].filter(
        (k) => (effectMultiset(actual.effects).get(k) ?? 0) < (effectMultiset(exp.effects).get(k) ?? 0),
      );
      const extra = [...effectMultiset(actual.effects).keys()].filter(
        (k) => (effectMultiset(exp.effects).get(k) ?? 0) < (effectMultiset(actual.effects).get(k) ?? 0),
      );
      defects.push(
        `${id}: effect-set mismatch — expected [${exp.effects.map(effectKey).join("; ")}] got [${actual.effects.map(effectKey).join("; ")}]` +
          (missing.length > 0 ? ` — missing: ${missing.join("; ")}` : "") +
          (extra.length > 0 ? ` — extra: ${extra.join("; ")}` : ""),
      );
    }
    if (actual.commandSha256 !== exp.commandSha256) {
      defects.push(`${id}: commandSha256 mismatch`);
    }
  }

  // ---- §11.2: UNKNOWN / PARSE_ERROR gate on the 20 unsupported fixtures ----
  const unsupportedIds = [...commands.keys()]
    .filter((id) => id.startsWith(UNSUPPORTED_PREFIX))
    .sort();
  let unknownPass = 0;
  console.log(`\n== §11.2 unsupported gate (n=${unsupportedIds.length}) ==`);
  for (const id of unsupportedIds) {
    const actual = pass1.get(id) as AnalysisReport;
    const cmd = commands.get(id) as CommandFixture;
    const problems = unknownGateProblems(actual, cmd.command);
    if (problems.length === 0) {
      unknownPass += 1;
    } else {
      defects.push(`${id}: UNKNOWN gate failed — ${problems.join("; ")}`);
    }
    console.log(`${id}: status=${actual.status} unknowns=${actual.unknowns.length} ${problems.length === 0 ? "OK" : "FAIL: " + problems.join("; ")}`);
  }
  console.log(`UNKNOWN gate: ${unknownPass}/${unsupportedIds.length} (gate 20/20)`);
  if (unknownPass !== unsupportedIds.length) {
    failures.push(`UNKNOWN gate ${unknownPass}/${unsupportedIds.length} < 20/20`);
  }

  // ---- §11.3a: repeatability 60/60 (same version, second full pass) ----
  const pass2 = await analyseAll(commands);
  let repeatMatches = 0;
  const repeatMismatches: string[] = [];
  for (const id of [...commands.keys()].sort()) {
    const a = JSON.stringify(coreReport(pass1.get(id) as AnalysisReport));
    const b = JSON.stringify(coreReport(pass2.get(id) as AnalysisReport));
    if (a === b) {
      repeatMatches += 1;
    } else {
      repeatMismatches.push(id);
    }
  }
  console.log(`\n== §11.3 repeatability ==`);
  console.log(`repeatability: ${repeatMatches}/60 core reports identical across two passes`);
  if (repeatMismatches.length > 0) {
    console.log(`mismatched ids: ${repeatMismatches.join(", ")}`);
    failures.push(`repeatability ${repeatMatches}/60 < 60/60`);
  }

  // ---- §11.3b: P95 <= 300 ms for a single 8 KiB command ----
  console.log(`\n== §11.3 latency (8 KiB probe, ${PERF_WARMUP_RUNS} warm-up + ${PERF_TIMED_RUNS} timed runs) ==`);
  const p95ByShell: Record<string, number> = {};
  for (const shell of ["bash", "pwsh"] as const) {
    const probe = buildProbeCommand(shell);
    const cwd = shell === "bash" ? BASH_CWD : PWSH_CWD;
    const platform = shell === "bash" ? "posix" : "windows";
    const input = { shell, platform, cwd, command: probe.command } as const;
    for (let i = 0; i < PERF_WARMUP_RUNS; i += 1) {
      await analyzeCommand(input);
    }
    const samples: number[] = [];
    let probeStatus = "";
    let probeEffects = 0;
    for (let i = 0; i < PERF_TIMED_RUNS; i += 1) {
      const t0 = performance.now();
      const report = await analyzeCommand(input);
      samples.push(performance.now() - t0);
      probeStatus = report.status;
      probeEffects = report.effects.length;
    }
    samples.sort((a, b) => a - b);
    const p95 = percentile(samples, 95);
    const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
    p95ByShell[shell] = p95;
    console.log(
      `${shell}: probe=${probe.bytes} bytes status=${probeStatus} effects=${probeEffects} ` +
        `min=${samples[0]?.toFixed(1)}ms mean=${mean.toFixed(1)}ms ` +
        `max=${samples[samples.length - 1]?.toFixed(1)}ms P95=${p95.toFixed(1)}ms (gate <= ${P95_MS_GATE}ms)`,
    );
    if (p95 > P95_MS_GATE) {
      failures.push(`${shell} 8 KiB P95 ${p95.toFixed(1)}ms > ${P95_MS_GATE}ms`);
    }
  }

  // ---- Defects ----
  console.log(`\n== defects (${defects.length}) ==`);
  if (defects.length === 0) {
    console.log(`none`);
  } else {
    for (const d of defects) console.log(`DEFECT: ${d}`);
  }

  // ---- Verdict ----
  console.log(`\n== verdict ==`);
  console.log(
    `macro-F1=${metrics.macroF1.toFixed(4)} (>= ${MACRO_F1_GATE.toFixed(2)}) | ` +
      `exact-set=${metrics.exactSetMatches}/${metrics.exactSetTotal} | ` +
      `UNKNOWN=${unknownPass}/${unsupportedIds.length} | ` +
      `repeat=${repeatMatches}/60 | ` +
      `P95 bash=${p95ByShell["bash"]?.toFixed(1)}ms pwsh=${p95ByShell["pwsh"]?.toFixed(1)}ms (<= ${P95_MS_GATE}ms)`,
  );
  if (failures.length > 0) {
    for (const f of failures) console.log(`FAIL: ${f}`);
    console.log(`compute-metrics: FAIL (${failures.length} gate failure(s))`);
    process.exitCode = 1;
    return;
  }
  console.log(`compute-metrics: PASS`);
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await main();
}
