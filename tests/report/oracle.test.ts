/**
 * P036 T008 — Oracle comparison through `analyzeCommand` (pinned
 * structural fields only).
 *
 * For every one of the 60 frozen fixtures: feed the command file to
 * the single core entry point and compare — in order — status,
 * commandSha256, effects and unknowns against `fixtures/expected/`.
 *
 * Comparison scope (honest — this is NOT a full-field comparison):
 * - effects: id (Oracle `<id>-e<n>` normalised to the aggregation
 *   scheme `e<n>` — `AnalyzeInput` carries no fixture id, so
 *   aggregation renumbers; see `src/core/analyze.ts`), kind, target,
 *   targetKind, scope, certainty, outsideWorkspace, ruleId and the
 *   full sourceSpan. Effect `reason` text is NOT compared.
 * - unknowns: reasonCode and the full sourceSpan. Unknown `message`
 *   text is NOT compared.
 * - the remaining report fields (schema / shell / platform / cwd /
 *   notExecuted / limitations) are asserted separately below.
 * - every report must pass `validateReport` (fail-closed invariants).
 *
 * Why reason/message are not pinned: they are engine-owned,
 * human-readable text, formally narrowed out of the pinned set by
 * ADR-002. An independent full-text comparison (review R1) found
 * 15/111 effect reasons and 9/24 unknown messages differing from
 * the frozen Oracle — all wording differences, no structural
 * divergence — and ADR-002 discloses the full list. Aligning the
 * engine text with the Oracle is a separate rules follow-up (see
 * ADR-002, "Follow-up work"); it is out of scope for T008, which
 * must not touch the rules. Messages are asserted non-empty only.
 *
 * Static checks only: no fixture command is ever executed.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeCommand } from "../../src/core/analyze.js";
import { REPORT_SCHEMA, type AnalysisReport } from "../../src/core/types.js";
import { validateReport } from "../../src/core/report.js";

const ROOT = process.cwd();
const CMD_DIR = join(ROOT, "fixtures", "commands");
const EXP_DIR = join(ROOT, "fixtures", "expected");

interface RawSpan {
  startByte: number;
  endByte: number;
  startRow: number;
  startColumn: number;
  endRow: number;
  endColumn: number;
}

interface RawCommand {
  id: string;
  shell: "bash" | "pwsh";
  command: string;
  cwd: string;
  platform: "posix" | "windows";
  variables?: Record<string, string>;
}

interface RawExpected {
  id: string;
  shell: string;
  status: string;
  commandSha256: string;
  effects: Array<{
    id: string;
    kind: string;
    target: string | null;
    targetKind: string;
    scope: string;
    certainty: string;
    outsideWorkspace: boolean | null;
    sourceSpan: RawSpan;
    ruleId: string;
    reason: string;
  }>;
  unknowns: Array<{
    reasonCode: string;
    message: string;
    sourceSpan: RawSpan;
  }>;
}

const IDS: string[] = readdirSync(CMD_DIR)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.slice(0, -".json".length))
  .sort();

function loadCommand(id: string): RawCommand {
  return JSON.parse(readFileSync(join(CMD_DIR, `${id}.json`), "utf8")) as RawCommand;
}

function loadExpected(id: string): RawExpected {
  return JSON.parse(readFileSync(join(EXP_DIR, `${id}.json`), "utf8")) as RawExpected;
}

/**
 * Expected report `cwd` per fixture. Default is the input cwd. The
 * exceptions are the fixtures where the final cwd is not the input
 * cwd: the two `cd` / `Set-Location` fixtures (unconditional, so the
 * final cwd moves), the `eval` / `Invoke-Expression` / dynamic-call
 * fixtures (arbitrary code may move the cwd) and the two
 * PARSE_ERROR fixtures (an unrecoverable boundary cannot prove no
 * `cd` ran).
 */
function expectedCwd(cmd: RawCommand): string | null {
  switch (cmd.id) {
    case "SF-B-16":
      return "/home/example.test/workspace/subdir";
    case "SF-P-14":
      return "C:\\Users\\example.test\\workspace\\subdir";
    case "SF-U-03":
    case "SF-U-11":
    case "SF-U-12":
    case "SF-U-13":
    case "SF-U-18":
      return null;
    default:
      return cmd.cwd;
  }
}

describe("T008 Oracle comparison — pinned structural fields (60/60 via analyzeCommand)", () => {
  it.each(IDS)("fixture %s matches the frozen oracle (pinned fields)", async (id) => {
    const cmd = loadCommand(id);
    const expected = loadExpected(id);

    const report: AnalysisReport = await analyzeCommand({
      shell: cmd.shell,
      command: cmd.command,
      cwd: cmd.cwd,
      platform: cmd.platform,
      variables: cmd.variables,
    });

    // Full-report fields (not in the Oracle subset).
    expect(report.schema).toBe(REPORT_SCHEMA);
    expect(report.shell).toBe(cmd.shell);
    expect(report.platform).toBe(cmd.platform);
    expect(report.notExecuted).toBe(true);
    expect(report.cwd).toBe(expectedCwd(cmd));
    expect(report.limitations.length).toBeGreaterThan(0);
    expect(report.limitations[0]).toMatch(/Static analysis only/);
    expect(validateReport(report)).toEqual([]);

    // Oracle subset.
    expect(report.status).toBe(expected.status);
    expect(report.commandSha256).toBe(expected.commandSha256);
    expect(report.effects).toHaveLength(expected.effects.length);
    expect(report.unknowns).toHaveLength(expected.unknowns.length);

    for (let i = 0; i < expected.effects.length; i++) {
      const got = report.effects[i] as AnalysisReport["effects"][number];
      const want = expected.effects[i] as RawExpected["effects"][number];
      // Oracle id `<id>-e<n>` normalises to the aggregation id `e<n>`.
      expect(got?.id).toBe(`e${i + 1}`);
      expect(got?.id).toBe(want.id.replace(`${id}-`, ""));
      expect(got, `effect ${i} of ${id}`).toMatchObject({
        kind: want.kind,
        target: want.target,
        targetKind: want.targetKind,
        scope: want.scope,
        certainty: want.certainty,
        outsideWorkspace: want.outsideWorkspace,
        ruleId: want.ruleId,
      });
      expect(got?.sourceSpan).toEqual(want.sourceSpan);
      // Effect `reason` text is NOT pinned (ADR-002): it is
      // engine-owned human-readable text. Asserted non-empty only.
      expect(typeof got?.reason).toBe("string");
      expect(got?.reason.length).toBeGreaterThan(0);
    }
    for (let i = 0; i < expected.unknowns.length; i++) {
      const got = report.unknowns[i];
      const want = expected.unknowns[i] as RawExpected["unknowns"][number];
      expect(got?.reasonCode, `unknown ${i} reasonCode of ${id}`).toBe(want.reasonCode);
      expect(got?.sourceSpan, `unknown ${i} span of ${id}`).toEqual(want.sourceSpan);
      // Unknown `message` text is NOT pinned (ADR-002): it is
      // engine-owned human-readable text. Asserted non-empty only.
      expect(typeof got?.message).toBe("string");
      expect(got?.message.length).toBeGreaterThan(0);
    }

    // The report carries no command text and no variable values.
    expect(Object.keys(report).sort()).toEqual([
      "commandSha256",
      "cwd",
      "effects",
      "limitations",
      "notExecuted",
      "platform",
      "schema",
      "shell",
      "status",
      "unknowns",
    ]);
    if (cmd.variables !== undefined) {
      // Raw variable values must not leak into the report. Only
      // values long enough to be distinctive are checked as
      // substrings (a 2-character value such as "20" occurs by
      // coincidence inside hashes and byte offsets).
      // Compare against the JSON-escaped form: a raw value stored in
      // the report would appear escaped in the serialisation.
      const serialised = JSON.stringify(report);
      for (const value of Object.values(cmd.variables)) {
        if (value.length >= 4) {
          expect(serialised).not.toContain(JSON.stringify(value).slice(1, -1));
        }
      }
    }
  });

  it("covers all 60 fixtures", () => {
    expect(IDS).toHaveLength(60);
    expect(new Set(IDS).size).toBe(60);
  });

  it("status distribution matches the Oracle index (37 / 21 / 2)", async () => {
    const counts: Record<string, number> = {};
    for (const id of IDS) {
      const cmd = loadCommand(id);
      const report = await analyzeCommand({
        shell: cmd.shell,
        command: cmd.command,
        cwd: cmd.cwd,
        platform: cmd.platform,
        variables: cmd.variables,
      });
      counts[report.status] = (counts[report.status] ?? 0) + 1;
    }
    expect(counts).toEqual({
      COMPLETE_WITHIN_SUBSET: 37,
      PARTIAL_UNKNOWN: 21,
      PARSE_ERROR: 2,
    });
  });

  it("writes a shellfootprint.report/v1 sample (SF-B-05 curl | bash)", async () => {
    const cmd = loadCommand("SF-B-05");
    const report = await analyzeCommand({
      shell: cmd.shell,
      command: cmd.command,
      cwd: cmd.cwd,
      platform: cmd.platform,
      variables: cmd.variables,
    });
    expect(report.status).toBe("PARTIAL_UNKNOWN");
    const outDir = join(ROOT, "evidence", "tests");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(
      join(outDir, "t008-sample-report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf-8",
    );
  });
});
