/**
 * T005 — variable snapshot tests.
 * Covers: snapshot-only lookup, braced/plain/env references, PowerShell
 * case-insensitivity, unresolved names, dynamic constructs, special
 * variables, and no re-expansion of snapshot values.
 */
import { describe, expect, it } from "vitest";
import {
  containsDynamicConstruct,
  createVariableSnapshot,
  describeVariableUsage,
  expandVariables,
  findUnsupportedBracedExpansion,
  fixVariableBoundaries,
  hasVariable,
  lookupVariable,
  parseVariableReferences,
} from "../../src/paths/variables";

describe("createVariableSnapshot / lookupVariable", () => {
  it("returns undefined for a missing name and the value when present", () => {
    const snap = createVariableSnapshot({ LINES: "20" });
    expect(lookupVariable(snap, "LINES", "bash")).toBe("20");
    expect(lookupVariable(snap, "MISSING", "bash")).toBeUndefined();
    expect(hasVariable(snap, "LINES", "bash")).toBe(true);
    expect(hasVariable(snap, "MISSING", "bash")).toBe(false);
  });

  it("is case-sensitive for Bash and case-insensitive for PowerShell", () => {
    const snap = createVariableSnapshot({ FilePath: "./data.csv" });
    expect(lookupVariable(snap, "filepath", "bash")).toBeUndefined();
    expect(lookupVariable(snap, "FILEPATH", "pwsh")).toBe("./data.csv");
    expect(lookupVariable(snap, "FilePath", "pwsh")).toBe("./data.csv");
  });

  it("copies the snapshot: later caller mutation does not leak in", () => {
    const record: Record<string, string> = { A: "1" };
    const snap = createVariableSnapshot(record);
    record.A = "2";
    record.B = "3";
    expect(lookupVariable(snap, "A", "bash")).toBe("1");
    expect(lookupVariable(snap, "B", "bash")).toBeUndefined();
  });

  it("an undefined record builds an empty snapshot", () => {
    const snap = createVariableSnapshot(undefined);
    expect(snap.size).toBe(0);
    expect(lookupVariable(snap, "HOME", "bash")).toBeUndefined();
  });
});

describe("parseVariableReferences", () => {
  it("finds plain and braced Bash references with offsets", () => {
    const refs = parseVariableReferences("cat $UNSET_VAR/file.txt ${OTHER}/x", "bash");
    expect(refs.map((r) => r.name)).toEqual(["UNSET_VAR", "OTHER"]);
    expect(refs[0].raw).toBe("$UNSET_VAR");
    expect(refs[0].start).toBe(4);
    expect(refs[0].end).toBe(14);
    expect(refs[1].raw).toBe("${OTHER}");
  });

  it("finds PowerShell $env: references and marks them", () => {
    const refs = parseVariableReferences(
      "Remove-Item $env:USERPROFILE\\Downloads\\old.zip",
      "pwsh",
    );
    expect(refs).toHaveLength(1);
    expect(refs[0].name).toBe("env:USERPROFILE");
    expect(refs[0].isEnv).toBe(true);
    expect(refs[0].start).toBe(12);
  });

  it("finds braced ${env:NAME} references", () => {
    const refs = parseVariableReferences("x ${env:HOME}/y", "pwsh");
    expect(refs.map((r) => r.name)).toEqual(["env:HOME"]);
    expect(refs[0].isEnv).toBe(true);
  });

  it("finds ${ENV:NAME} / ${Env:NAME} with any env: case (F-02)", () => {
    for (const raw of ["x ${ENV:HOME}/y", "x ${Env:HOME}/y", "x ${eNv:HOME}/y"]) {
      const refs = parseVariableReferences(raw, "pwsh");
      expect(refs.map((r) => r.name)).toEqual(["env:HOME"]);
      expect(refs[0].isEnv).toBe(true);
    }
  });

  it("matches $ENV:NAME whole instead of reporting a bare $ENV (F-02)", () => {
    const refs = parseVariableReferences("$ENV:USERPROFILE\\Downloads", "pwsh");
    expect(refs).toHaveLength(1);
    expect(refs[0].name).toBe("env:USERPROFILE");
    expect(refs[0].raw).toBe("$ENV:USERPROFILE");
    expect(refs[0].isEnv).toBe(true);
  });

  it("reports a lone trailing $ as no reference", () => {
    expect(parseVariableReferences("price $", "bash")).toEqual([]);
  });
});

describe("findUnsupportedBracedExpansion (F-01)", () => {
  it("returns the offending ${...} text for parameter expansions", () => {
    expect(findUnsupportedBracedExpansion("${VAR:-def}", "bash")).toBe("${VAR:-def}");
    expect(findUnsupportedBracedExpansion("${VAR#pre}", "bash")).toBe("${VAR#pre}");
    expect(findUnsupportedBracedExpansion("${VAR%..}", "bash")).toBe("${VAR%..}");
    expect(findUnsupportedBracedExpansion("${VAR/a/b}", "bash")).toBe("${VAR/a/b}");
    expect(findUnsupportedBracedExpansion("${VAR:-/tmp}/x", "bash")).toBe("${VAR:-/tmp}");
    expect(findUnsupportedBracedExpansion("${VAR", "bash")).toBe("${VAR");
  });

  it("returns null for simple braced and plain references", () => {
    expect(findUnsupportedBracedExpansion("${VAR}/x", "bash")).toBeNull();
    expect(findUnsupportedBracedExpansion("$VAR/x", "bash")).toBeNull();
    expect(findUnsupportedBracedExpansion("./plain.txt", "bash")).toBeNull();
    expect(findUnsupportedBracedExpansion("${env:HOME}/x", "pwsh")).toBeNull();
    expect(findUnsupportedBracedExpansion("${ENV:HOME}/x", "pwsh")).toBeNull();
    expect(findUnsupportedBracedExpansion("${VAR:-def}", "pwsh")).toBe("${VAR:-def}");
  });
});

describe("expandVariables", () => {
  it("expands a provided Bash variable (SF-B-07 shape: $LINES)", () => {
    const snap = createVariableSnapshot({ LINES: "20" });
    const out = expandVariables("head -n $LINES ./logs/app.log", snap, "bash");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      expect(out.expanded).toBe("head -n 20 ./logs/app.log");
      expect(out.resolvedNames).toEqual(["LINES"]);
    }
  });

  it("expands a provided PowerShell variable (SF-P-13 shape: $FilePath)", () => {
    const snap = createVariableSnapshot({ FilePath: "./data.csv" });
    const out = expandVariables("$FilePath", snap, "pwsh");
    expect(out).toEqual({
      status: "resolved",
      expanded: "./data.csv",
      resolvedNames: ["FilePath"],
    });
  });

  it("resolves $env:NAME from either the env: key or the bare key", () => {
    const byEnvKey = createVariableSnapshot({ "env:USERPROFILE": "C:\\Users\\x" });
    expect(expandVariables("$env:USERPROFILE\\a", byEnvKey, "pwsh").status).toBe("resolved");
    const byBareKey = createVariableSnapshot({ USERPROFILE: "C:\\Users\\x" });
    const out = expandVariables("$env:USERPROFILE\\a", byBareKey, "pwsh");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") expect(out.expanded).toBe("C:\\Users\\x\\a");
  });

  it("reports unresolved names without guessing (SF-U-07 / SF-U-08 shape)", () => {
    const snap = createVariableSnapshot({});
    for (const raw of ["$UNSET_VAR/file.txt", "$HOME/.config/app.conf"]) {
      const out = expandVariables(raw, snap, "bash");
      expect(out.status).toBe("unresolved");
      if (out.status === "unresolved") {
        expect(out.unresolvedNames).toHaveLength(1);
      }
    }
    const out = expandVariables("$UNSET_VAR/file.txt", snap, "bash");
    if (out.status === "unresolved") {
      expect(out.unresolvedNames).toEqual(["UNSET_VAR"]);
    }
  });

  it("lists every unresolved name when several are missing", () => {
    const out = expandVariables("$A/$B/x", createVariableSnapshot({}), "bash");
    expect(out.status).toBe("unresolved");
    if (out.status === "unresolved") {
      expect(out.unresolvedNames).toEqual(["A", "B"]);
    }
  });

  it("does not re-expand a snapshot value that itself contains $", () => {
    const snap = createVariableSnapshot({ A: "$B", B: "x" });
    const out = expandVariables("$A", snap, "bash");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") expect(out.expanded).toBe("$B");
  });

  it("marks command substitution and backquotes dynamic, never evaluated", () => {
    expect(containsDynamicConstruct("$(cat ./run.py)")).toBe(true);
    expect(containsDynamicConstruct("`date`")).toBe(true);
    expect(containsDynamicConstruct("./plain.txt")).toBe(false);
    const snap = createVariableSnapshot({});
    expect(expandVariables('python3 -c "$(cat ./run.py)"', snap, "bash").status).toBe("dynamic");
    expect(expandVariables("echo `date`", snap, "bash").status).toBe("dynamic");
  });

  it("marks special shell variables dynamic ($?, $$, $9)", () => {
    const snap = createVariableSnapshot({});
    for (const raw of ["$?/x", "$$/x", "$9/x"]) {
      expect(expandVariables(raw, snap, "bash").status).toBe("dynamic");
    }
  });

  it("marks Bash parameter expansions dynamic, never literal (F-01)", () => {
    // Even when VAR is in the snapshot, the default/trim form is not
    // a plain lookup: still dynamic, never a silent literal.
    const snap = createVariableSnapshot({ VAR: "v" });
    for (const raw of ["${VAR:-def}", "${VAR#pre}", "${VAR%..}", "${VAR/a/b}", "${VAR:-/tmp}/x"]) {
      expect(expandVariables(raw, snap, "bash").status).toBe("dynamic");
    }
  });

  it("keeps $UNSET_VAR and ${UNSET_VAR} unresolved, not dynamic (F-01 control)", () => {
    const snap = createVariableSnapshot({});
    for (const raw of ["$UNSET_VAR", "${UNSET_VAR}", "$UNSET_VAR/file.txt"]) {
      const out = expandVariables(raw, snap, "bash");
      expect(out.status).toBe("unresolved");
      if (out.status === "unresolved") {
        expect(out.unresolvedNames).toEqual(["UNSET_VAR"]);
      }
    }
  });

  it("resolves ${ENV:NAME} / ${Env:NAME} like ${env:NAME} (F-02)", () => {
    const byEnvKey = createVariableSnapshot({ "env:HOME": "C:\\Users\\x" });
    for (const raw of ["${ENV:HOME}", "${Env:HOME}", "${env:HOME}"]) {
      const out = expandVariables(raw, byEnvKey, "pwsh");
      expect(out.status).toBe("resolved");
      if (out.status === "resolved") expect(out.expanded).toBe("C:\\Users\\x");
    }
    const byBareKey = createVariableSnapshot({ USERPROFILE: "C:\\Users\\x" });
    const out = expandVariables("$ENV:USERPROFILE\\a", byBareKey, "pwsh");
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") expect(out.expanded).toBe("C:\\Users\\x\\a");
  });

  it("reports unresolved $ENV: / ${ENV:} names in env:NAME form (F-02)", () => {
    const snap = createVariableSnapshot({});
    const braced = expandVariables("${ENV:HOME}/x", snap, "pwsh");
    expect(braced.status).toBe("unresolved");
    if (braced.status === "unresolved") expect(braced.unresolvedNames).toEqual(["env:HOME"]);
    const bare = expandVariables("$ENV:USERPROFILE", snap, "pwsh");
    expect(bare.status).toBe("unresolved");
    if (bare.status === "unresolved") expect(bare.unresolvedNames).toEqual(["env:USERPROFILE"]);
  });

  it("leaves text without references resolved unchanged", () => {
    const out = expandVariables("./logs/app.log", createVariableSnapshot({}), "bash");
    expect(out).toEqual({
      status: "resolved",
      expanded: "./logs/app.log",
      resolvedNames: [],
    });
  });
});

describe("describeVariableUsage", () => {
  it("reports name, resolved flag and span — and no value", () => {
    const span = {
      startByte: 4,
      endByte: 15,
      startRow: 0,
      startColumn: 4,
      endRow: 0,
      endColumn: 15,
    };
    const usage = describeVariableUsage("UNSET_VAR", false, span);
    expect(usage).toEqual({ name: "UNSET_VAR", resolved: false, sourceSpan: span });
    expect(JSON.stringify(usage)).not.toContain("secret");
  });
});

describe("fixVariableBoundaries (T013-FIX-01 FIX1, review P1-1)", () => {
  const plain = (text: string) => ({ text, verbatim: false });
  it("rewrites a trailing unbraced $NAME to ${NAME} before a name-character part", () => {
    expect(fixVariableBoundaries([plain("$D"), plain("x")])).toEqual(["${D}", "x"]);
    expect(fixVariableBoundaries([plain("$D"), plain("2")])).toEqual(["${D}", "2"]);
    expect(fixVariableBoundaries([plain("$D"), plain("_x")])).toEqual(["${D}", "_x"]);
    expect(fixVariableBoundaries([plain("a$D"), plain("x")])).toEqual(["a${D}", "x"]);
    expect(fixVariableBoundaries([plain("$D"), plain("$E"), plain("x")])).toEqual([
      "$D",
      "${E}",
      "x",
    ]);
  });
  it("leaves the boundary alone when the next part cannot extend the name", () => {
    expect(fixVariableBoundaries([plain("$D"), plain("/x")])).toEqual(["$D", "/x"]);
    expect(fixVariableBoundaries([plain("$D"), plain("$E")])).toEqual(["$D", "$E"]);
    expect(fixVariableBoundaries([plain("$D"), plain("")])).toEqual(["$D", ""]);
    expect(fixVariableBoundaries([plain("$D")])).toEqual(["$D"]);
  });
  it("never rewrites braced references, special variables, verbatim or escaped $", () => {
    expect(fixVariableBoundaries([plain("${D}"), plain("x")])).toEqual(["${D}", "x"]);
    expect(fixVariableBoundaries([plain("$?"), plain("x")])).toEqual(["$?", "x"]);
    expect(fixVariableBoundaries([plain("$1"), plain("x")])).toEqual(["$1", "x"]);
    expect(
      fixVariableBoundaries([{ text: "$D", verbatim: true }, plain("x")]),
    ).toEqual(["$D", "x"]);
    expect(fixVariableBoundaries([plain("\\$D"), plain("x")])).toEqual(["\\$D", "x"]);
    // An even run of backslashes means the $ is a real reference.
    expect(fixVariableBoundaries([plain("\\\\$D"), plain("x")])).toEqual([
      "\\\\${D}",
      "x",
    ]);
  });
});
