/**
 * P036 T012 — §11 acceptance metrics pinned as vitest tests.
 *
 * The same gates `scripts/compute-metrics.ts` enforces, checked here
 * through the test runner so a regression fails `npm test`:
 * - §11.1 macro-F1 >= 0.90 on the 40 supported fixtures (SF-B + SF-P),
 *   multi-label per-kind P/R/F1 over the five identifiable kinds
 *   (READ / WRITE / DELETE / NETWORK / EXEC), with every kind's F1
 *   listed and the sample-level exact-set accuracy recorded.
 *   Effect sets compare on kind + target + targetKind + scope only;
 *   effect `reason` / unknown `message` text is NOT pinned (ADR-002).
 *   F1 is only interpreted on this fixed synthetic supported subset;
 *   it is NOT a claim about arbitrary real shell commands.
 * - §11.2 all 20 unsupported/dynamic fixtures (SF-U) report
 *   PARTIAL_UNKNOWN or PARSE_ERROR — 0 may report
 *   COMPLETE_WITHIN_SUBSET — with a source span and a reason code on
 *   every unknown item.
 * - §11.3 fixed fixtures reproduce 60/60 (same version, second full
 *   pass, core reports identical) and a single 8 KiB command analyses
 *   at P95 <= 300 ms (warmed up, 30 timed runs, per shell).
 *
 * The pure computation (per-kind P/R/F1, macro-F1, exact-set,
 * UNKNOWN-gate check, 8 KiB probe builder, percentile, core-report
 * canonicalisation) is imported from `scripts/compute-metrics.ts`,
 * so the script and these tests cannot drift apart. The tests only
 * drive `analyzeCommand` and assert the gates.
 *
 * Static checks only: no command string in any test is executed.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import type { AnalysisReport } from "../../src/core/types.js";
import {
  BASH_CWD,
  FIVE_KINDS,
  MACRO_F1_GATE,
  P95_MS_GATE,
  PERF_TIMED_RUNS,
  PERF_WARMUP_RUNS,
  PWSH_CWD,
  buildProbeCommand,
  computeMetrics,
  coreReport,
  percentile,
  unknownGateProblems,
  type CommandFixture,
  type ExpectedFixture,
  type MetricsResult,
} from "../../scripts/compute-metrics.js";

const ROOT = process.cwd();
const CMD_DIR = join(ROOT, "fixtures", "commands");
const EXP_DIR = join(ROOT, "fixtures", "expected");

function loadDir<T>(dir: string): Map<string, T> {
  const out = new Map<string, T>();
  for (const name of readdirSync(dir).sort()) {
    const doc = JSON.parse(readFileSync(join(dir, name), "utf-8")) as T & { id: string };
    out.set(doc.id, doc);
  }
  return out;
}

const commands = loadDir<CommandFixture>(CMD_DIR);
const expected = loadDir<ExpectedFixture>(EXP_DIR);

async function analyseAll(): Promise<Map<string, AnalysisReport>> {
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

function logPerKindTable(metrics: MetricsResult): void {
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
}

describe("T012 metrics (PROJECT_BOOK §11)", () => {
  let pass1: Map<string, AnalysisReport>;
  let metrics: MetricsResult;

  beforeAll(async () => {
    expect(commands.size).toBe(60);
    expect(expected.size).toBe(60);
    pass1 = await analyseAll();
    const supportedIds = [...commands.keys()]
      .filter((id) => id.startsWith("SF-B-") || id.startsWith("SF-P-"))
      .sort();
    expect(supportedIds).toHaveLength(40);
    metrics = computeMetrics(
      supportedIds.map((id) => ({
        expected: expected.get(id) as ExpectedFixture,
        actual: pass1.get(id) as AnalysisReport,
      })),
    );
    logPerKindTable(metrics);
  }, 120_000);

  it("§11.1 macro-F1 >= 0.90 on the 40 supported fixtures", () => {
    expect(metrics.macroF1).toBeGreaterThanOrEqual(MACRO_F1_GATE);
  });

  it("§11.1 every one of the five kinds has a listed F1 with support", () => {
    expect(metrics.perKind.map((k) => k.kind)).toEqual([...FIVE_KINDS]);
    for (const k of metrics.perKind) {
      expect(k.support).toBeGreaterThan(0);
      expect(Number.isFinite(k.f1)).toBe(true);
      expect(k.f1).toBeGreaterThanOrEqual(0);
      expect(k.f1).toBeLessThanOrEqual(1);
    }
  });

  it("§11.1 exact-set accuracy is recorded (40 supported fixtures)", () => {
    expect(metrics.exactSetTotal).toBe(40);
    expect(Number.isFinite(metrics.exactSetAccuracy)).toBe(true);
    expect(metrics.exactSetAccuracy).toBeGreaterThanOrEqual(0);
    expect(metrics.exactSetAccuracy).toBeLessThanOrEqual(1);
    expect(metrics.exactSetMatches).toBeLessThanOrEqual(metrics.exactSetTotal);
  });

  it("§11.2 all 20 unsupported fixtures report UNKNOWN/PARSE_ERROR with span + reason code", () => {
    const unsupportedIds = [...commands.keys()]
      .filter((id) => id.startsWith("SF-U-"))
      .sort();
    expect(unsupportedIds).toHaveLength(20);
    for (const id of unsupportedIds) {
      const actual = pass1.get(id) as AnalysisReport;
      const cmd = commands.get(id) as CommandFixture;
      const problems = unknownGateProblems(actual, cmd.command);
      expect(
        problems,
        `${id}: ${problems.join("; ")} (status=${actual.status})`,
      ).toEqual([]);
    }
  });

  it("§11.3 fixed fixtures reproduce 60/60 (second full pass, core reports identical)", async () => {
    const pass2 = await analyseAll();
    const mismatches: string[] = [];
    for (const id of [...commands.keys()].sort()) {
      const a = JSON.stringify(coreReport(pass1.get(id) as AnalysisReport));
      const b = JSON.stringify(coreReport(pass2.get(id) as AnalysisReport));
      if (a !== b) mismatches.push(id);
    }
    console.log(`repeatability: ${60 - mismatches.length}/60 core reports identical`);
    expect(mismatches).toEqual([]);
  }, 120_000);

  it("§11.3 single 8 KiB command analyses at P95 <= 300 ms (warmed up, 30 timed runs)", async () => {
    for (const shell of ["bash", "pwsh"] as const) {
      const probe = buildProbeCommand(shell);
      expect(probe.bytes).toBe(8192);
      const input = {
        shell,
        platform: (shell === "bash" ? "posix" : "windows") as "posix" | "windows",
        cwd: shell === "bash" ? BASH_CWD : PWSH_CWD,
        command: probe.command,
      };
      for (let i = 0; i < PERF_WARMUP_RUNS; i += 1) {
        await analyzeCommand(input);
      }
      const samples: number[] = [];
      for (let i = 0; i < PERF_TIMED_RUNS; i += 1) {
        const t0 = performance.now();
        await analyzeCommand(input);
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      const p95 = percentile(samples, 95);
      const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
      console.log(
        `${shell}: 8 KiB probe min=${(samples[0] as number).toFixed(1)}ms ` +
          `mean=${mean.toFixed(1)}ms max=${(samples[samples.length - 1] as number).toFixed(1)}ms ` +
          `P95=${p95.toFixed(1)}ms (gate <= ${P95_MS_GATE}ms)`,
      );
      expect(p95).toBeLessThanOrEqual(P95_MS_GATE);
    }
  }, 180_000);
});
