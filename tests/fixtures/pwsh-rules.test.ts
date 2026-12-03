/**
 * P036 T007 — PowerShell rules against the frozen Oracle fixtures.
 *
 * Static checks only: reads fixtures/commands/*.json and
 * fixtures/expected/*.json, feeds the command text to
 * `analyzePowershell`, and compares effects (kind, target,
 * targetKind, scope, certainty, outsideWorkspace, sourceSpan,
 * ruleId, reason) and unknowns (reasonCode, message, sourceSpan)
 * with the frozen expectation. Effect ids are normalised away
 * (the oracle's `SF-P-01-e1` ids are fixture ids, not rule ids).
 * Status is derived from the rule result exactly as T008 will do:
 * isParseError → PARSE_ERROR, unknowns non-empty →
 * PARTIAL_UNKNOWN, otherwise COMPLETE_WITHIN_SUBSET.
 *
 * Nothing here is executed; no child process is started and no
 * environment variable is read.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzePowershell } from "../../src/rules/powershell.js";
import type { EffectRecord, UnknownRecord } from "../../src/core/types.js";

const ROOT = process.cwd();
const CMD_DIR = join(ROOT, "fixtures", "commands");
const EXP_DIR = join(ROOT, "fixtures", "expected");

interface RawCommand {
  id: string;
  shell: string;
  command: string;
  cwd: string;
  platform: string;
  variables?: Record<string, string>;
}

interface RawExpected {
  id: string;
  shell: string;
  status: string;
  effects: Array<Omit<EffectRecord, "id"> & { id: string }>;
  unknowns: UnknownRecord[];
}

function load<T>(dir: string, id: string): T {
  return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf-8")) as T;
}

/** All 20 supported PowerShell fixtures plus the PowerShell SF-U set. */
const IDS = [
  ...Array.from({ length: 20 }, (_, i) => `SF-P-${String(i + 1).padStart(2, "0")}`),
  "SF-U-12",
  "SF-U-13",
  "SF-U-14",
  "SF-U-17",
  "SF-U-18",
];

function derivedStatus(result: {
  unknowns: UnknownRecord[];
  isParseError: boolean;
}): string {
  if (result.isParseError) return "PARSE_ERROR";
  if (result.unknowns.length > 0) return "PARTIAL_UNKNOWN";
  return "COMPLETE_WITHIN_SUBSET";
}

describe("pwsh rules against Oracle fixtures", () => {
  for (const id of IDS) {
    it(`pwsh fixture ${id} matches the frozen Oracle`, async () => {
      const cmd = load<RawCommand>(CMD_DIR, id);
      const expected = load<RawExpected>(EXP_DIR, id);
      expect(cmd.shell).toBe("pwsh");
      expect(expected.shell).toBe("pwsh");

      const result = await analyzePowershell({
        command: cmd.command,
        cwd: cmd.cwd,
        platform: cmd.platform as "windows" | "posix",
        variables: cmd.variables,
      });

      // Effects: compare everything except the id (normalised away).
      const actualEffects = result.effects.map(({ id: _id, ...rest }) => rest);
      const expectedEffects = expected.effects.map(
        ({ id: _id, ...rest }) => rest,
      );
      expect(actualEffects).toEqual(expectedEffects);

      // Unknowns: reason code, message and span, in span order.
      expect(result.unknowns).toEqual(expected.unknowns);

      // Status derived exactly as T008 will derive it.
      expect(derivedStatus(result)).toBe(expected.status);

      // Invariant: every unknowns entry matches an UNKNOWN effect
      // span — except PARSE_ERROR, which has no effects and covers
      // the whole command.
      if (expected.status === "PARSE_ERROR") {
        expect(result.effects).toEqual([]);
        expect(result.unknowns).toHaveLength(1);
        expect(result.unknowns[0].sourceSpan.startByte).toBe(0);
        expect(result.unknowns[0].sourceSpan.endByte).toBe(
          Buffer.byteLength(cmd.command, "utf8"),
        );
      } else {
        for (const unknown of result.unknowns) {
          expect(
            result.effects.some(
              (fx) =>
                fx.kind === "UNKNOWN" &&
                fx.sourceSpan.startByte === unknown.sourceSpan.startByte &&
                fx.sourceSpan.endByte === unknown.sourceSpan.endByte,
            ),
          ).toBe(true);
        }
      }
    });
  }
});
