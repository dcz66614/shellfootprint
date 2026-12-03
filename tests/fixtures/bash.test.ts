/**
 * P036 T006 — Bash fixture-consistency tests.
 *
 * For every Bash fixture (SF-B-01..20, SF-U-01..11, SF-U-15/16/19/20):
 * read fixtures/commands/<id>.json and fixtures/expected/<id>.json,
 * run parseBash + applyBashRules, and compare — in order — effects
 * (kind, ruleId, target, targetKind, scope, certainty,
 * outsideWorkspace, span start/end, effect id), unknowns (reasonCode,
 * span start/end) and status.
 *
 * Reason / message text is NOT compared: the oracle pins the
 * structure, and the task card fixes the comparison fields.
 * Static checks only: no fixture command is ever executed.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBash } from "../../src/parsers/bash.js";
import { applyBashRules } from "../../src/rules/bash.js";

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

interface RawExpected {
  id: string;
  shell: string;
  status: string;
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

interface RawCommand {
  id: string;
  shell: string;
  command: string;
  cwd: string;
  platform: string;
  variables?: Record<string, string>;
}

const BASH_IDS: string[] = [
  ...Array.from({ length: 20 }, (_, i) => `SF-B-${String(i + 1).padStart(2, "0")}`),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => `SF-U-${String(n).padStart(2, "0")}`),
  "SF-U-15",
  "SF-U-16",
  "SF-U-19",
  "SF-U-20",
];

function loadCommand(id: string): RawCommand {
  return JSON.parse(readFileSync(join(CMD_DIR, `${id}.json`), "utf8")) as RawCommand;
}

function loadExpected(id: string): RawExpected {
  return JSON.parse(readFileSync(join(EXP_DIR, `${id}.json`), "utf8")) as RawExpected;
}

describe("T006 fixture consistency (Bash)", () => {
  it.each(BASH_IDS)("fixture %s matches the frozen oracle", (id) => {
    const cmd = loadCommand(id);
    const expected = loadExpected(id);
    expect(cmd.shell).toBe("bash");
    expect(expected.shell).toBe("bash");

    const parse = parseBash(cmd.command);
    const result = applyBashRules(parse, {
      fixtureId: id,
      cwd: cmd.cwd,
      variables: cmd.variables,
    });

    expect(result.status).toBe(expected.status);
    expect(result.effects).toHaveLength(expected.effects.length);
    expect(result.unknowns).toHaveLength(expected.unknowns.length);

    for (let i = 0; i < expected.effects.length; i++) {
      const got = result.effects[i];
      const want = expected.effects[i] as RawExpected["effects"][number];
      expect(got, `effect ${i} of ${id}`).toMatchObject({
        id: want.id,
        kind: want.kind,
        target: want.target,
        targetKind: want.targetKind,
        scope: want.scope,
        certainty: want.certainty,
        outsideWorkspace: want.outsideWorkspace,
        ruleId: want.ruleId,
      });
      expect(got?.sourceSpan.startByte, `effect ${i} startByte of ${id}`).toBe(want.sourceSpan.startByte);
      expect(got?.sourceSpan.endByte, `effect ${i} endByte of ${id}`).toBe(want.sourceSpan.endByte);
      expect(got?.sourceSpan.startRow, `effect ${i} startRow of ${id}`).toBe(want.sourceSpan.startRow);
      expect(got?.sourceSpan.startColumn, `effect ${i} startColumn of ${id}`).toBe(want.sourceSpan.startColumn);
      expect(got?.sourceSpan.endRow, `effect ${i} endRow of ${id}`).toBe(want.sourceSpan.endRow);
      expect(got?.sourceSpan.endColumn, `effect ${i} endColumn of ${id}`).toBe(want.sourceSpan.endColumn);
    }

    for (let i = 0; i < expected.unknowns.length; i++) {
      const got = result.unknowns[i];
      const want = expected.unknowns[i] as RawExpected["unknowns"][number];
      expect(got?.reasonCode, `unknown ${i} reasonCode of ${id}`).toBe(want.reasonCode);
      expect(got?.sourceSpan.startByte, `unknown ${i} startByte of ${id}`).toBe(want.sourceSpan.startByte);
      expect(got?.sourceSpan.endByte, `unknown ${i} endByte of ${id}`).toBe(want.sourceSpan.endByte);
    }

    // Every UNKNOWN effect has a matching unknowns[] entry (same span).
    // PARSE_ERROR is the exception: it carries unknowns[] but no effects.
    if (result.status !== "PARSE_ERROR") {
      const unknownEffects = result.effects.filter((e) => e.kind === "UNKNOWN");
      expect(unknownEffects).toHaveLength(result.unknowns.length);
      for (let i = 0; i < unknownEffects.length; i++) {
        expect(unknownEffects[i]?.sourceSpan.startByte).toBe(result.unknowns[i]?.sourceSpan.startByte);
        expect(unknownEffects[i]?.sourceSpan.endByte).toBe(result.unknowns[i]?.sourceSpan.endByte);
      }
    } else {
      expect(result.effects).toHaveLength(0);
    }
  });

  it("covers all 35 Bash fixtures", () => {
    expect(BASH_IDS).toHaveLength(35);
    expect(new Set(BASH_IDS).size).toBe(35);
  });
});
