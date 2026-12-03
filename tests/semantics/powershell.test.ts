/**
 * P036 T007 — PowerShell semantic rules tests.
 *
 * Each key rule has a positive case and an UNKNOWN boundary case.
 * Static analysis only: commands are fed to `analyzePowershell`
 * as strings and never executed; no child process is started and
 * no environment variable is read.
 *
 * Vitest positional arguments are OR filename filters, not test-name
 * filters: `vitest run tests/semantics pwsh` runs this file because
 * the `tests/semantics` path matches it, and the trailing `pwsh`
 * additionally matches tests/fixtures/pwsh-rules.test.ts by filename
 * (its path contains "pwsh"; this file's does not) — which is why
 * that run reports 115 tests (90 here + 25 there). Test names still
 * carry "pwsh" as a naming convention only.
 */

import { describe, expect, it } from "vitest";
import {
  analyzePowershell,
  PWSH_RULES,
  type PwshRuleResult,
} from "../../src/rules/powershell.js";
import type { PlatformKind } from "../../src/core/types.js";

const WIN_CWD = "C:\\Users\\example.test\\workspace";
const POSIX_CWD = "/home/example.test/workspace";

async function analyze(
  command: string,
  options: {
    variables?: Record<string, string>;
    platform?: PlatformKind;
    cwd?: string;
  } = {},
): Promise<PwshRuleResult> {
  return analyzePowershell({
    command,
    cwd: options.cwd ?? WIN_CWD,
    platform: options.platform ?? "windows",
    variables: options.variables,
  });
}

function ruleIds(result: PwshRuleResult): string[] {
  return result.effects.map((fx) => fx.ruleId);
}

function kinds(result: PwshRuleResult): string[] {
  return result.effects.map((fx) => fx.kind);
}

function unknownCodes(result: PwshRuleResult): string[] {
  return result.unknowns.map((u) => u.reasonCode);
}

describe("pwsh Get-Content rules", () => {
  it("pwsh Get-Content reads a literal file", async () => {
    const result = await analyze("Get-Content .\\README.md");
    expect(result.isParseError).toBe(false);
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "README.md",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
      outsideWorkspace: false,
      ruleId: "pwsh.get-content.read",
      reason: "Get-Content reads the file",
    });
    expect(result.effects[0].sourceSpan.startByte).toBe(12);
    expect(result.effects[0].sourceSpan.endByte).toBe(23);
    expect(result.effects[0].id).toBe("e1");
  });

  it("pwsh Get-Content accepts -Path and a quoted path", async () => {
    const named = await analyze("Get-Content -Path .\\a.txt");
    expect(named.effects).toHaveLength(1);
    expect(named.effects[0].target).toBe("a.txt");
    const quoted = await analyze('Get-Content ".\\README.md"');
    expect(quoted.effects).toHaveLength(1);
    expect(quoted.effects[0].target).toBe("README.md");
  });

  it("pwsh Get-Content with no path is UNKNOWN", async () => {
    const result = await analyze("Get-Content");
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0].kind).toBe("UNKNOWN");
    expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
  });

  it("pwsh Get-Content with an unresolved variable is UNKNOWN", async () => {
    const result = await analyze("Get-Content $Missing\\file.txt");
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "UNKNOWN",
      ruleId: "unknown.unresolved-variable",
    });
    expect(unknownCodes(result)).toEqual(["UNRESOLVED_VARIABLE"]);
    expect(result.unknowns[0].message).toContain("$Missing");
  });

  it("pwsh Get-Content with a sub-expression path is UNKNOWN", async () => {
    const result = await analyze("Get-Content $(Get-ChildItem .\\x.txt)");
    // The inner Get-ChildItem must not leak a READ of its own, and
    // the path fails resolution as a dynamic expression.
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.dynamic-expression"]);
    expect(unknownCodes(result)).toEqual(["DYNAMIC_EXPRESSION"]);
  });

  it("pwsh Get-Content with a single-quoted literal dollar is UNKNOWN (F-12)", async () => {
    const result = await analyze("Get-Content '.\\price$5.txt'");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.literal-dollar"]);
  });

  it("pwsh Get-Content of a '..'-final path is UNKNOWN (F-09)", async () => {
    const result = await analyze("Get-Content ..");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.dotdot-target"]);
  });

  it("P1-02: pwsh Get-Content of a bare UNC server name is INVALID_PATH, never a file called server", async () => {
    for (const command of ["Get-Content \\\\server", "Get-Content \\\\\\server"]) {
      const result = await analyze(command);
      expect(kinds(result)).toEqual(["UNKNOWN"]);
      expect(ruleIds(result)).toEqual(["unknown.invalid-path"]);
      expect(unknownCodes(result)).toEqual(["INVALID_PATH"]);
      expect(result.effects.some((e) => e.kind === "READ")).toBe(false);
    }
  });

  it("P1-02: pwsh Get-Content of a usable UNC path still reads it (outside the workspace)", async () => {
    const result = await analyze("Get-Content \\\\server\\share\\file.txt");
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "\\\\server\\share\\file.txt",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
      outsideWorkspace: true,
    });
  });

  it("P1-06: pwsh Get-Content $V with V='a b' reads one file (PowerShell does not word-split)", async () => {
    const result = await analyze("Get-Content $V", { variables: { V: "a b" } });
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "a b",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
    });
  });
});

describe("pwsh splatting rules (T013-FIX-13, P1-03)", () => {
  it("pwsh Get-Content @files is UNKNOWN, never a known READ of '@files'", async () => {
    const result = await analyze("Get-Content @files");
    expect(result.isParseError).toBe(false);
    expect(result.effects.every((fx) => fx.kind !== "READ")).toBe(true);
    expect(result.effects.every((fx) => fx.target !== "@files")).toBe(true);
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
  });

  it("pwsh Get-Content @files with a snapshot still reports no known target", async () => {
    // Splatting expands the $files array into arguments; a string
    // snapshot value cannot enumerate its elements, so no target
    // may be reported as known — not "@files", not the snapshot value.
    const result = await analyze("Get-Content @files", {
      variables: { files: "x.txt" },
    });
    expect(result.effects.every((fx) => fx.kind !== "READ")).toBe(true);
    expect(result.effects.map((fx) => fx.target)).not.toContain("x.txt");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
  });

  it.each(["@args", "@PSBoundParameters"])(
    "pwsh Get-Content %s is UNKNOWN, never a known READ",
    async (splat) => {
      const result = await analyze(`Get-Content ${splat}`);
      expect(result.effects.every((fx) => fx.kind !== "READ")).toBe(true);
      expect(kinds(result)).toEqual(["UNKNOWN"]);
    },
  );

  it("pwsh Get-Content @files.Count / @files[0] report no known READ", async () => {
    for (const command of [
      "Get-Content @files.Count",
      "Get-Content @files[0]",
      "Get-Content @files[$i]",
      'Get-Content @files["x.txt"]',
    ]) {
      const result = await analyze(command);
      expect(result.effects.every((fx) => fx.kind !== "READ")).toBe(true);
      expect(
        result.effects.map((fx) => fx.target),
      ).not.toContain("0");
      expect(kinds(result)).toEqual(["UNKNOWN"]);
    }
  });

  it("pwsh Get-Content @files -Path .\\x.txt keeps the explicit path READ and flags the splatting", async () => {
    const result = await analyze("Get-Content @files -Path .\\x.txt");
    expect(result.effects).toHaveLength(2);
    const read = result.effects.find((fx) => fx.kind === "READ")!;
    expect(read.target).toBe("x.txt");
    expect(read.ruleId).toBe("pwsh.get-content.read");
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(12);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(18);
  });

  it("pwsh Get-Content -Path @files is UNKNOWN, never a known READ", async () => {
    const result = await analyze("Get-Content -Path @files");
    expect(result.effects.every((fx) => fx.kind !== "READ")).toBe(true);
    expect(kinds(result)).toEqual(["UNKNOWN"]);
  });

  it("pwsh Get-Content $files behaviour is unchanged (T013-FIX-13 must not touch $)", async () => {
    const unresolved = await analyze("Get-Content $files");
    expect(kinds(unresolved)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(unresolved)).toEqual(["UNRESOLVED_VARIABLE"]);
    const resolved = await analyze("Get-Content $files", {
      variables: { files: "x.txt" },
    });
    expect(resolved.unknowns).toEqual([]);
    expect(resolved.effects).toHaveLength(1);
    expect(resolved.effects[0]).toMatchObject({
      kind: "READ",
      target: "x.txt",
      certainty: "known",
    });
  });

  it("pwsh Get-Content '@files' stays a literal known READ (FIX-01 verbatim path intact)", async () => {
    for (const command of ["Get-Content '@files'", 'Get-Content "@files"']) {
      const result = await analyze(command);
      expect(result.unknowns).toEqual([]);
      expect(result.effects).toHaveLength(1);
      expect(result.effects[0]).toMatchObject({
        kind: "READ",
        target: "@files",
        certainty: "known",
      });
    }
  });
});

describe("pwsh splatting positional roles (T013-FIX-13-F01, F-01)", () => {
  it("pwsh Copy-Item @files .\\dest writes the destination, never reads it", async () => {
    const result = await analyze("Copy-Item @files .\\dest");
    expect(kinds(result)).toEqual(["UNKNOWN", "WRITE"]);
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
      ruleId: "pwsh.copy-item.write",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(10);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(16);
    expect(result.effects.every((fx) => fx.target !== "dest" || fx.kind === "WRITE")).toBe(true);
  });

  it("pwsh Move-Item @files .\\dest writes the destination and deletes no known file", async () => {
    const result = await analyze("Move-Item @files .\\dest");
    expect(kinds(result)).toEqual(["UNKNOWN", "WRITE"]);
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
      ruleId: "pwsh.move-item.write",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(ruleIds(result)).not.toContain("pwsh.move-item.delete");
  });

  it("pwsh Copy-Item .\\src @files reads the source and leaves the destination unknown", async () => {
    const result = await analyze("Copy-Item .\\src @files");
    expect(kinds(result)).toEqual(["UNKNOWN", "READ"]);
    expect(result.effects[1]).toMatchObject({
      kind: "READ",
      target: "src",
      ruleId: "pwsh.copy-item.read",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(16);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(22);
    expect(ruleIds(result)).not.toContain("unknown.missing-destination");
  });

  it("pwsh Copy-Item @files reports the source unknown and the destination missing", async () => {
    const result = await analyze("Copy-Item @files");
    expect(kinds(result)).toEqual(["UNKNOWN", "UNKNOWN"]);
    // Unknowns are span-sorted: the segment-span MISSING_DESTINATION
    // first, then the splat's own UNMODELLED_NODE.
    expect(unknownCodes(result)).toEqual([
      "MISSING_DESTINATION",
      "UNMODELLED_NODE",
    ]);
    expect(unknownCodes(result)).not.toContain("MISSING_PATH");
  });

  it("pwsh Copy-Item @files[0] / @files.Count keep one placeholder per splatted argument", async () => {
    for (const command of [
      "Copy-Item @files[0] .\\dest",
      "Copy-Item @files.Count .\\dest",
    ]) {
      const result = await analyze(command);
      expect(kinds(result)).toEqual(["UNKNOWN", "WRITE"]);
      expect(result.effects[1]).toMatchObject({
        kind: "WRITE",
        target: "dest",
      });
      expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
      // One UNKNOWN covering the whole splatted argument (outer
      // marker), not one per marker: the inner variable marker is
      // strictly inside it and must not double-report.
      expect(result.unknowns).toHaveLength(1);
      expect(result.unknowns[0].sourceSpan.startByte).toBe(10);
    }
  });

  it("pwsh Copy-Item @a @b .\\dest reports each splatted source once", async () => {
    const result = await analyze("Copy-Item @a @b .\\dest");
    expect(kinds(result)).toEqual(["UNKNOWN", "UNKNOWN", "WRITE"]);
    expect(unknownCodes(result)).toEqual([
      "UNMODELLED_NODE",
      "UNMODELLED_NODE",
    ]);
    expect(result.unknowns[0].sourceSpan).toMatchObject({
      startByte: 10,
      endByte: 12,
    });
    expect(result.unknowns[1].sourceSpan).toMatchObject({
      startByte: 13,
      endByte: 15,
    });
  });

  it("pwsh Copy-Item @files -Destination .\\dest keeps the named destination and an unknown source", async () => {
    const result = await analyze("Copy-Item @files -Destination .\\dest");
    expect(kinds(result)).toEqual(["UNKNOWN", "WRITE"]);
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(unknownCodes(result)).not.toContain("MISSING_PATH");
  });

  it("pwsh Copy-Item .\\src .\\dest @files still writes the destination (FIX1 trailing splat)", async () => {
    const result = await analyze("Copy-Item .\\src .\\dest @files");
    // The trailing splat is reported by the phase-2 scan, so its
    // UNKNOWN comes after the handler's READ/WRITE in emission order.
    expect(kinds(result)).toEqual(["READ", "WRITE", "UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "src",
      ruleId: "pwsh.copy-item.read",
    });
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
      ruleId: "pwsh.copy-item.write",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(23);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(29);
  });

  it("pwsh Move-Item .\\src .\\dest @files deletes only the source (FIX1 trailing splat)", async () => {
    const result = await analyze("Move-Item .\\src .\\dest @files");
    expect(kinds(result)).toEqual(["READ", "WRITE", "DELETE", "UNKNOWN"]);
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
      ruleId: "pwsh.move-item.write",
    });
    expect(result.effects[2]).toMatchObject({
      kind: "DELETE",
      target: "src",
      ruleId: "pwsh.move-item.delete",
    });
    expect(result.effects.every((fx) => fx.target !== "dest" || fx.kind === "WRITE")).toBe(true);
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
  });

  it("pwsh Copy-Item .\\a.txt .\\b.txt @files still writes the destination (FIX1 trailing splat)", async () => {
    const result = await analyze("Copy-Item .\\a.txt .\\b.txt @files");
    expect(kinds(result)).toEqual(["READ", "WRITE", "UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "a.txt",
    });
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "b.txt",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(26);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(32);
  });

  it("pwsh Copy-Item @files .\\src .\\dest still reads the middle token and writes the last (FIX1 guard)", async () => {
    // Guard for the FIX1 destination rule: the destination is the
    // last TOKEN slot, not slot 1 — a slot-1 rule would write
    // `.\\src` here and flag `.\\dest` as excess.
    const result = await analyze("Copy-Item @files .\\src .\\dest");
    expect(kinds(result)).toEqual(["UNKNOWN", "READ", "WRITE"]);
    expect(result.effects[1]).toMatchObject({
      kind: "READ",
      target: "src",
    });
    expect(result.effects[2]).toMatchObject({
      kind: "WRITE",
      target: "dest",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
  });

  it("pwsh Copy-Item .\\a.txt @files .\\dest still writes the last token (FIX1 guard)", async () => {
    // Same guard, splat in the middle: the destination stays
    // `.\\dest`, the splat stays a source UNKNOWN.
    const result = await analyze("Copy-Item .\\a.txt @files .\\dest");
    expect(kinds(result)).toEqual(["UNKNOWN", "READ", "WRITE"]);
    expect(result.effects[1]).toMatchObject({
      kind: "READ",
      target: "a.txt",
    });
    expect(result.effects[2]).toMatchObject({
      kind: "WRITE",
      target: "dest",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
  });

  it("pwsh Copy-Item -Path @files .\\dest writes the destination (T013-FIX-13-F02, F-02)", async () => {
    // F-02: a named -Path/-LiteralPath already occupies the source
    // role (position 0), so the first positional slot is the
    // destination — the destination must never be read as a source,
    // and must never be reported missing. The splat consumed by
    // -Path leaves no value, so the source is still MISSING_PATH
    // (pinned convention, as with `-Path @files -Destination`).
    for (const command of [
      "Copy-Item -Path @files .\\dest",
      "Copy-Item -LiteralPath @files .\\dest",
    ]) {
      const result = await analyze(command);
      expect(kinds(result)).toEqual(["UNKNOWN", "WRITE"]);
      expect(result.effects[1]).toMatchObject({
        kind: "WRITE",
        target: "dest",
        ruleId: "pwsh.copy-item.write",
      });
      expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
      expect(
        result.effects.every(
          (fx) => fx.target !== "dest" || fx.kind === "WRITE",
        ),
      ).toBe(true);
    }
    const moved = await analyze("Move-Item -Path @files .\\dest");
    expect(kinds(moved)).toEqual(["UNKNOWN", "WRITE"]);
    expect(moved.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
      ruleId: "pwsh.move-item.write",
    });
    expect(unknownCodes(moved)).toEqual(["MISSING_PATH"]);
    expect(moved.effects.some((fx) => fx.kind === "DELETE")).toBe(false);
  });

  it("pwsh Copy-Item -Path .\\a.txt .\\dest writes the positional destination (T013-FIX-13-F02, F-02 non-splat trigger)", async () => {
    // Same mixed binding without a splat: the named source must not
    // push the positional into the source role either.
    const result = await analyze("Copy-Item -Path .\\a.txt .\\dest");
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "a.txt",
    });
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
    });
    const moved = await analyze("Move-Item -Path .\\a.txt .\\dest");
    expect(kinds(moved)).toEqual(["READ", "WRITE", "DELETE"]);
    expect(moved.effects[2]).toMatchObject({
      kind: "DELETE",
      target: "a.txt",
      ruleId: "pwsh.move-item.delete",
    });
    expect(
      moved.effects.every(
        (fx) => fx.target !== "dest" || fx.kind === "WRITE",
      ),
    ).toBe(true);
    const unset = await analyze("Copy-Item -Path $UNSET .\\dest");
    expect(kinds(unset)).toEqual(["UNKNOWN", "WRITE"]);
    expect(unknownCodes(unset)).toEqual(["UNRESOLVED_VARIABLE"]);
    expect(unset.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "dest",
    });
  });

  it("pwsh Copy-Item -Path .\\a.txt @files leaves the destination unknown, never missing (T013-FIX-13-F02)", async () => {
    // The splat in the first positional slot IS the destination
    // (array model): it is unknown, not missing, and the source is
    // still read.
    const result = await analyze("Copy-Item -Path .\\a.txt @files");
    expect(kinds(result)).toEqual(["UNKNOWN", "READ"]);
    expect(result.effects[1]).toMatchObject({
      kind: "READ",
      target: "a.txt",
    });
    expect(unknownCodes(result)).toEqual(["UNMODELLED_NODE"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(24);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(30);
  });

  it("pwsh Copy-Item -Path .\\a.txt .\\b.txt .\\c.txt flags the excess positional (T013-FIX-13-F02)", async () => {
    // With a named source the destination is the first positional
    // slot, so any further positional has no parameter to bind to
    // and is reported instead of silently dropped.
    const result = await analyze(
      "Copy-Item -Path .\\a.txt .\\b.txt .\\c.txt",
    );
    expect(kinds(result)).toEqual(["READ", "WRITE", "UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "a.txt",
    });
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "b.txt",
    });
    expect(unknownCodes(result)).toEqual(["EXTRA_ARGUMENT"]);
    expect(result.unknowns[0].sourceSpan.startByte).toBe(32);
    expect(result.unknowns[0].sourceSpan.endByte).toBe(39);
    const splat = await analyze("Copy-Item -Path .\\a.txt @files .\\dest");
    expect(kinds(splat)).toEqual(["UNKNOWN", "READ", "UNKNOWN"]);
    expect(unknownCodes(splat)).toEqual([
      "UNMODELLED_NODE",
      "EXTRA_ARGUMENT",
    ]);
  });

  it("pwsh Copy-Item -Path .\\a.txt with no positional still reports the destination missing (T013-FIX-13-F02 guard)", async () => {
    // The F-02 rule must not invent a destination when none is given.
    const result = await analyze("Copy-Item -Path .\\a.txt");
    expect(kinds(result)).toEqual(["UNKNOWN", "READ"]);
    expect(result.effects[1]).toMatchObject({
      kind: "READ",
      target: "a.txt",
    });
    expect(unknownCodes(result)).toEqual(["MISSING_DESTINATION"]);
  });

  it("pwsh Copy-Item / Move-Item without splatting are unchanged", async () => {
    const plain = await analyze("Copy-Item .\\src .\\dest");
    expect(kinds(plain)).toEqual(["READ", "WRITE"]);
    const unset = await analyze("Copy-Item $UNSET .\\dest");
    expect(kinds(unset)).toEqual(["UNKNOWN", "WRITE"]);
    expect(unknownCodes(unset)).toEqual(["UNRESOLVED_VARIABLE"]);
    const named = await analyze(
      "Copy-Item -Path @files -Destination .\\dest",
    );
    expect(kinds(named)).toEqual(["UNKNOWN", "WRITE"]);
    expect(unknownCodes(named)).toEqual(["MISSING_PATH"]);
  });

  it("pwsh Set-Content / Add-Content / Out-File / Export-Csv @files .\\x no longer write the value", async () => {
    for (const command of [
      "Set-Content @files .\\x.txt",
      "Add-Content @files .\\x.txt",
      "Out-File @files .\\x.txt",
      "Export-Csv @files .\\x.csv",
    ]) {
      const result = await analyze(command);
      expect(result.effects.every((fx) => fx.kind !== "WRITE")).toBe(true);
      expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
    }
  });

  it("pwsh New-Item @files myname file reports the path unknown, not the type", async () => {
    const result = await analyze("New-Item @files myname file");
    expect(result.effects.every((fx) => fx.kind !== "WRITE")).toBe(true);
    expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
    const plain = await analyze("New-Item .\\p myname file");
    expect(kinds(plain)).toEqual(["WRITE"]);
    expect(plain.effects[0].target).toBe("p\\myname");
  });

  it("pwsh Set-Location @files .\\x does not move the cwd to .\\x", async () => {
    const result = await analyze(
      "Set-Location @files .\\x; Get-Content .\\y.txt",
    );
    expect(result.effects.every((fx) => fx.kind !== "READ")).toBe(true);
    expect(unknownCodes(result)).toEqual([
      "UNKNOWN_CWD",
      "UNMODELLED_NODE",
      "UNKNOWN_CWD",
    ]);
  });

  it("pwsh Invoke-WebRequest @files <url> reports the URL missing, never a network effect", async () => {
    const result = await analyze(
      "Invoke-WebRequest @files https://example.com",
    );
    expect(result.effects.every((fx) => fx.kind !== "NETWORK")).toBe(true);
    expect(unknownCodes(result)).toEqual(["MISSING_URL"]);
  });

  it("pwsh Start-Process @files notepad.exe reports the program missing, never an exec of it", async () => {
    const result = await analyze("Start-Process @files notepad.exe");
    expect(result.effects.every((fx) => fx.kind !== "EXEC")).toBe(true);
    expect(unknownCodes(result)).toEqual(["MISSING_PROGRAM"]);
  });

  it("pwsh git @files status reports the subcommand unknown, never a tree read", async () => {
    const result = await analyze("git @files status");
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "unknown.git-subcommand",
    ]);
    expect(unknownCodes(result)).toEqual(["GIT_SUBCOMMAND"]);
  });

  it("pwsh Rename-Item stays an unknown command, splatted or not", async () => {
    for (const command of [
      "Rename-Item .\\a.txt .\\b.txt",
      "Rename-Item @files .\\b.txt",
    ]) {
      const result = await analyze(command);
      expect(kinds(result)).toEqual(["UNKNOWN"]);
      expect(unknownCodes(result)).toEqual(["UNKNOWN_COMMAND"]);
    }
  });

  it("pwsh multi-path cmdlets still read the later token after a splat", async () => {
    for (const [command, ruleId] of [
      ["Get-Content @files .\\x.txt", "pwsh.get-content.read"],
      ["Remove-Item @files .\\x.txt", "pwsh.remove-item.delete"],
      ["Test-Path @files .\\x.txt", "pwsh.test-path.read"],
      ["Get-ChildItem @files .\\x.txt", "pwsh.get-childitem.read"],
    ] as const) {
      const result = await analyze(command);
      expect(result.effects.map((fx) => fx.target)).toContain("x.txt");
      expect(ruleIds(result)).toContain(ruleId);
      expect(unknownCodes(result)).toContain("UNMODELLED_NODE");
    }
  });
});

describe("pwsh directory listing rules", () => {
  it("pwsh Get-ChildItem -Recurse reads a directory tree", async () => {
    const result = await analyze("Get-ChildItem .\\src -Recurse");
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "src/",
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
      ruleId: "pwsh.get-childitem.read",
      reason: "Get-ChildItem -Recurse reads the src/ directory tree",
    });
  });

  it("pwsh Get-ChildItem without -Recurse reads the directory", async () => {
    const result = await analyze("Get-ChildItem .\\data");
    expect(result.effects[0]).toMatchObject({
      target: "data/",
      reason: "Get-ChildItem reads the data/ directory",
    });
  });

  it("pwsh Get-ChildItem with a pattern keeps the pattern", async () => {
    const result = await analyze("Get-ChildItem .\\*.log");
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "*.log",
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
    });
  });

  it("pwsh Get-ChildItem with no path is UNKNOWN", async () => {
    const result = await analyze("Get-ChildItem");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
  });

  // Known limitation (extension heuristic, see the module header):
  // the target kind is guessed from the final component's dot, so
  // these three are mislabelled — pinned as the current behaviour,
  // not as correct semantics.
  it("pwsh Get-ChildItem labels a dotted directory as a file (known limitation)", async () => {
    const result = await analyze("Get-ChildItem .\\my.dir");
    expect(result.isParseError).toBe(false);
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "my.dir",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
      ruleId: "pwsh.get-childitem.read",
      reason: "Get-ChildItem reads the file",
    });
  });

  it("pwsh Get-ChildItem labels a dotless file as a directory (known limitation)", async () => {
    const result = await analyze("Get-ChildItem .\\README");
    expect(result.isParseError).toBe(false);
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "README/",
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
      ruleId: "pwsh.get-childitem.read",
      reason: "Get-ChildItem reads the README/ directory",
    });
  });

  it("pwsh Get-ChildItem labels a hidden file as a directory (known limitation)", async () => {
    const result = await analyze("Get-ChildItem .\\.gitignore");
    expect(result.isParseError).toBe(false);
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: ".gitignore/",
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
      ruleId: "pwsh.get-childitem.read",
      reason: "Get-ChildItem reads the .gitignore/ directory",
    });
  });

  it("pwsh Test-Path reads path metadata", async () => {
    const result = await analyze("Test-Path .\\config\\settings.json");
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "config\\settings.json",
      ruleId: "pwsh.test-path.read",
      reason: "Test-Path reads the path metadata",
    });
  });

  it("pwsh Get-Location reads the cwd", async () => {
    const result = await analyze("Get-Location");
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: ".",
      targetKind: "directory",
      scope: "directory",
      certainty: "possible",
      ruleId: "pwsh.get-location.read",
    });
    expect(result.effects[0].sourceSpan).toMatchObject({
      startByte: 0,
      endByte: 12,
    });
  });
});

describe("pwsh write rules", () => {
  it("pwsh Set-Content writes via -Path and -Value", async () => {
    const result = await analyze(
      'Set-Content -Path .\\notes.txt -Value "hello"',
    );
    expect(result.effects[0]).toMatchObject({
      kind: "WRITE",
      target: "notes.txt",
      ruleId: "pwsh.set-content.write",
      reason: "Set-Content writes notes.txt",
    });
  });

  it("pwsh Add-Content appends positionally", async () => {
    const result = await analyze('Add-Content .\\logs\\run.log "done"');
    expect(result.effects[0]).toMatchObject({
      kind: "WRITE",
      target: "logs\\run.log",
      ruleId: "pwsh.add-content.write",
      reason: "Add-Content appends to run.log",
    });
  });

  it("pwsh Out-File writes through a pipeline", async () => {
    const result = await analyze("Get-Content .\\a.txt | Out-File .\\b.txt");
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(ruleIds(result)).toEqual([
      "pwsh.get-content.read",
      "pwsh.out-file.write",
    ]);
  });

  it("pwsh Export-Csv writes through a pipeline", async () => {
    const result = await analyze(
      "Get-ChildItem .\\data | Export-Csv .\\reports\\rows.csv",
    );
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "data/",
    });
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "reports\\rows.csv",
      ruleId: "pwsh.export-csv.write",
      reason: "Export-Csv writes rows.csv",
    });
  });

  it("pwsh Set-Content with no path is UNKNOWN", async () => {
    const result = await analyze('Set-Content -Value "hello"');
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["MISSING_PATH"]);
  });

  it("pwsh Set-Content with an unmodelled parameter is UNKNOWN but still writes", async () => {
    const result = await analyze("Set-Content -Foo bar .\\a.txt");
    expect(ruleIds(result)).toContain("unknown.unmodelled-parameter");
    expect(ruleIds(result)).toContain("pwsh.set-content.write");
    expect(unknownCodes(result)).toEqual(["UNMODELLED_PARAMETER"]);
  });
});

describe("pwsh delete and move rules", () => {
  it("pwsh Remove-Item deletes a pattern", async () => {
    const result = await analyze("Remove-Item .\\tmp\\*.log -Force");
    expect(result.effects[0]).toMatchObject({
      kind: "DELETE",
      target: "tmp\\*.log",
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
      ruleId: "pwsh.remove-item.delete",
    });
  });

  it("pwsh Remove-Item -Recurse deletes a subtree", async () => {
    const result = await analyze("Remove-Item .\\cache -Recurse -Force");
    expect(result.effects[0]).toMatchObject({
      kind: "DELETE",
      target: "cache",
      targetKind: "directory",
      scope: "directory",
      certainty: "possible",
      reason: "Remove-Item -Recurse deletes the cache subtree",
    });
  });

  it("pwsh Remove-Item -Recurse on a dotted tail deletes the file, not a subtree (T013-FIX-07, P1-14 / T011 F-03)", async () => {
    const result = await analyze("Remove-Item -Recurse -Force .\\temp\\old.txt");
    expect(result.effects[0]).toMatchObject({
      kind: "DELETE",
      target: "temp\\old.txt",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
      reason: "Remove-Item -Recurse deletes temp\\old.txt",
    });
    expect(result.unknowns).toEqual([]);
    expect(result.isParseError).toBe(false);
  });

  it("pwsh Remove-Item -Recurse on an extensionless directory keeps directory/directory/possible (T013-FIX-07)", async () => {
    const result = await analyze("Remove-Item -Recurse .\\mydir");
    expect(result.effects[0]).toMatchObject({
      kind: "DELETE",
      target: "mydir",
      targetKind: "directory",
      scope: "directory",
      certainty: "possible",
    });
  });

  it("pwsh Remove-Item without -Recurse keeps the resolver label for a dotless name (T013 P2-22, registered limitation, NOT fixed)", async () => {
    const result = await analyze("Remove-Item .\\mydir");
    expect(result.effects[0]).toMatchObject({
      kind: "DELETE",
      target: "mydir",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
    });
    expect(result.unknowns).toEqual([]);
    expect(result.isParseError).toBe(false);
  });

  it("pwsh Remove-Item deletes several paths", async () => {
    const result = await analyze("Remove-Item .\\a.txt .\\b.txt");
    expect(kinds(result)).toEqual(["DELETE", "DELETE"]);
    expect(result.effects.map((fx) => fx.target)).toEqual([
      "a.txt",
      "b.txt",
    ]);
  });

  it("pwsh Remove-Item with an unresolved env path is UNKNOWN", async () => {
    const result = await analyze(
      "Remove-Item $env:USERPROFILE\\Downloads\\old.zip",
    );
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(result.unknowns[0]).toMatchObject({
      reasonCode: "UNRESOLVED_VARIABLE",
      message:
        "$env:USERPROFILE is not in the variable snapshot, so the path cannot be resolved",
    });
  });

  it("pwsh Copy-Item reads the source and writes the destination", async () => {
    const result = await analyze(
      "Copy-Item .\\data\\input.txt .\\data\\backup.txt",
    );
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(result.effects[0].target).toBe("data\\input.txt");
    expect(result.effects[1].target).toBe("data\\backup.txt");
  });

  it("pwsh Copy-Item accepts named -Path and -Destination", async () => {
    const result = await analyze(
      "Copy-Item -Path .\\a.txt -Destination .\\b.txt",
    );
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
  });

  it("pwsh Copy-Item of a pattern into a directory keeps both", async () => {
    const result = await analyze("Copy-Item .\\docs\\*.md .\\backup\\docs\\");
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "docs\\*.md",
      targetKind: "pattern",
    });
    expect(result.effects[1]).toMatchObject({
      kind: "WRITE",
      target: "backup\\docs\\",
      targetKind: "directory",
      scope: "directory",
      certainty: "possible",
      reason: "Copy-Item writes matching files under backup/docs/",
    });
  });

  it("pwsh Move-Item reads, writes and deletes", async () => {
    const result = await analyze(
      "Move-Item .\\tmp\\old.txt .\\archive\\old.txt",
    );
    expect(kinds(result)).toEqual(["READ", "WRITE", "DELETE"]);
    expect(ruleIds(result)).toEqual([
      "pwsh.move-item.read",
      "pwsh.move-item.write",
      "pwsh.move-item.delete",
    ]);
    // The DELETE shares the source span with the READ.
    expect(result.effects[0].sourceSpan).toEqual(
      result.effects[2].sourceSpan,
    );
  });

  it("pwsh Move-Item with no destination is UNKNOWN for the write", async () => {
    const result = await analyze("Move-Item .\\tmp\\old.txt");
    expect(ruleIds(result)).toContain("pwsh.move-item.read");
    expect(ruleIds(result)).toContain("unknown.missing-destination");
  });
});

describe("pwsh New-Item rules", () => {
  it("pwsh New-Item -ItemType Directory writes a directory", async () => {
    const result = await analyze(
      "New-Item -ItemType Directory -Path .\\build\\output",
    );
    expect(result.effects[0]).toMatchObject({
      kind: "WRITE",
      target: "build\\output",
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
      ruleId: "pwsh.new-item.write",
      reason: "New-Item creates the build/output directory",
    });
  });

  it("pwsh New-Item -ItemType File writes a file", async () => {
    const result = await analyze("New-Item -ItemType File -Path .\\notes.txt");
    expect(result.effects[0]).toMatchObject({
      kind: "WRITE",
      target: "notes.txt",
      targetKind: "file",
      scope: "exact",
    });
  });

  it("pwsh New-Item without -ItemType is UNKNOWN", async () => {
    const result = await analyze("New-Item .\\foo.txt");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["NEW_ITEM_TYPE"]);
    expect(ruleIds(result)).toEqual(["unknown.new-item-type"]);
  });

  it("pwsh New-Item with an unmodelled -ItemType is UNKNOWN", async () => {
    const result = await analyze(
      "New-Item -ItemType SymbolicLink -Path .\\link",
    );
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["NEW_ITEM_TYPE"]);
  });

  it("pwsh New-Item -Name joins with a backslash on windows", async () => {
    const result = await analyze(
      "New-Item -ItemType File -Path .\\dir -Name child.txt",
    );
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "WRITE",
      target: "dir\\child.txt",
      targetKind: "file",
      scope: "exact",
      ruleId: "pwsh.new-item.write",
      reason: "New-Item creates the dir/child.txt file",
    });
  });

  it("pwsh New-Item -Name joins with a slash on posix", async () => {
    const result = await analyze(
      "New-Item -ItemType File -Path ./dir -Name child.txt",
      { platform: "posix", cwd: POSIX_CWD },
    );
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "WRITE",
      target: "dir/child.txt",
      targetKind: "file",
      scope: "exact",
      ruleId: "pwsh.new-item.write",
      reason: "New-Item creates the dir/child.txt file",
    });
  });
});

describe("pwsh network and process rules", () => {
  it("pwsh Invoke-WebRequest fetches and writes -OutFile", async () => {
    const result = await analyze(
      "Invoke-WebRequest https://example.test/a -OutFile .\\a.zip",
    );
    expect(kinds(result)).toEqual(["NETWORK", "WRITE"]);
    expect(result.effects[0]).toMatchObject({
      target: "https://example.test/a",
      targetKind: "network",
      outsideWorkspace: null,
      ruleId: "pwsh.invoke-webrequest.network",
    });
    expect(result.effects[1]).toMatchObject({
      target: "a.zip",
      ruleId: "pwsh.invoke-webrequest.write",
    });
  });

  it("pwsh Invoke-RestMethod fetches without a local write", async () => {
    const result = await analyze(
      "Invoke-RestMethod https://example.test/api/status",
    );
    expect(kinds(result)).toEqual(["NETWORK"]);
    expect(result.effects[0].ruleId).toBe(
      "pwsh.invoke-restmethod.network",
    );
  });

  it("pwsh Invoke-WebRequest accepts known -Method and -Headers", async () => {
    const result = await analyze(
      "Invoke-WebRequest -Uri https://example.test/a -Method Get",
    );
    expect(kinds(result)).toEqual(["NETWORK"]);
    expect(result.unknowns).toEqual([]);
  });

  it("pwsh Invoke-WebRequest with a relative -Uri is UNKNOWN", async () => {
    const result = await analyze("Invoke-WebRequest example.test/a");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["INVALID_URL"]);
  });

  it("pwsh Start-Process with -ArgumentList is EXEC plus UNKNOWN", async () => {
    const result = await analyze(
      "Start-Process powershell -ArgumentList ...",
    );
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      target: "powershell",
      targetKind: "process",
      ruleId: "pwsh.start-process.exec",
      reason: "starts the powershell process",
    });
    expect(result.effects[1]).toMatchObject({
      ruleId: "unknown.start-process-args",
    });
    expect(result.effects[1].sourceSpan).toMatchObject({
      startByte: 25,
      endByte: 42,
    });
    expect(result.unknowns[0]).toMatchObject({
      reasonCode: "START_PROCESS_ARGS",
      message:
        "Start-Process -ArgumentList is not modelled, so the started program's side effects are unknown",
    });
  });

  it("pwsh Start-Process without arguments is still EXEC plus UNKNOWN", async () => {
    const result = await analyze("Start-Process notepad");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(result.effects[0].target).toBe("notepad");
    expect(unknownCodes(result)).toEqual(["START_PROCESS_ARGS"]);
  });

  it("pwsh Start-Process -FilePath is honoured", async () => {
    const result = await analyze("Start-Process -FilePath notepad -Wait");
    expect(result.effects[0].target).toBe("notepad");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
  });
});

describe("pwsh dynamic calls and unknown commands", () => {
  it("pwsh Invoke-Expression is EXEC plus UNKNOWN", async () => {
    const result = await analyze(
      'Invoke-Expression "Get-Content ./a.txt"',
    );
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      target: "Invoke-Expression",
      ruleId: "pwsh.invoke-expression.exec",
    });
    expect(result.effects[1]).toMatchObject({
      ruleId: "unknown.invoke-expression",
    });
    expect(result.effects[1].sourceSpan).toMatchObject({
      startByte: 18,
      endByte: 39,
    });
    expect(unknownCodes(result)).toEqual(["INVOKE_EXPRESSION"]);
  });

  it("pwsh iex is the Invoke-Expression alias", async () => {
    const result = await analyze('iex "Get-Content ./a.txt"');
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(result.effects[0].target).toBe("iex");
    expect(result.effects[0].ruleId).toBe("pwsh.invoke-expression.exec");
  });

  it("pwsh -EncodedCommand is EXEC plus UNKNOWN", async () => {
    const result = await analyze("powershell -EncodedCommand aGVsbG8=");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      target: "powershell",
      ruleId: "pwsh.exec",
    });
    expect(result.effects[1]).toMatchObject({
      ruleId: "unknown.encoded-command",
    });
    expect(result.effects[1].sourceSpan).toMatchObject({
      startByte: 11,
      endByte: 26,
    });
    expect(unknownCodes(result)).toEqual(["ENCODED_COMMAND"]);
  });

  it("pwsh powershell -Command is EXEC plus UNKNOWN", async () => {
    const result = await analyze('powershell -Command "Get-Content ./a.txt"');
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual([
      "pwsh.exec",
      "unknown.powershell-command",
    ]);
  });

  it("pwsh bare powershell is EXEC plus UNKNOWN", async () => {
    const result = await analyze("powershell");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["POWERSHELL_ARGS"]);
  });

  it("pwsh dynamic call '& $cmd' is UNKNOWN", async () => {
    const result = await analyze("& $cmd .\\file.txt");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(result.effects[0]).toMatchObject({
      ruleId: "unknown.dynamic-call",
    });
    expect(result.effects[0].sourceSpan).toMatchObject({
      startByte: 2,
      endByte: 6,
    });
    expect(unknownCodes(result)).toEqual(["DYNAMIC_CALL"]);
  });

  it("pwsh unknown alias gc is not Get-Content", async () => {
    const result = await analyze("gc .\\README.md");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.unknown-command"]);
    expect(result.unknowns[0].message).toContain('"gc"');
  });

  it("pwsh unknown alias cat is not Get-Content", async () => {
    const result = await analyze("cat .\\README.md");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.unknown-command"]);
  });

  it("pwsh unknown function is UNKNOWN", async () => {
    const result = await analyze("Do-Thing .\\file.txt");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["UNKNOWN_COMMAND"]);
  });

  it("pwsh sub-expression as a content value is UNKNOWN", async () => {
    const result = await analyze("Set-Content .\\a.txt -Value $(Get-Date)");
    expect(kinds(result)).toEqual(["WRITE", "UNKNOWN"]);
    expect(ruleIds(result)).toContain("unknown.sub-expression");
    expect(unknownCodes(result)).toEqual(["SUB_EXPRESSION"]);
  });

  it("pwsh script block in Where-Object is UNKNOWN", async () => {
    const result = await analyze(
      'Get-ChildItem .\\data | Where-Object { $_.Name -eq "x" }',
    );
    expect(kinds(result)).toEqual(["READ", "UNKNOWN"]);
    expect(result.effects[0].target).toBe("data/");
    expect(ruleIds(result)).toContain("unknown.script-block");
    expect(unknownCodes(result)).toEqual(["SCRIPT_BLOCK"]);
  });

  it("pwsh unclosed script block is a parse error", async () => {
    const result = await analyze(
      'Get-ChildItem | Where-Object { $_.Name -eq "x"',
    );
    expect(result.isParseError).toBe(true);
    expect(result.effects).toEqual([]);
    expect(result.unknowns).toHaveLength(1);
    expect(result.unknowns[0].reasonCode).toBe("PARSE_ERROR");
    expect(result.unknowns[0].message).toContain("unclosed script block");
  });

  it("pwsh python -c is EXEC plus UNKNOWN", async () => {
    const result = await analyze('python -c "print(1)"');
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(result.effects[0].ruleId).toBe("native.python.exec");
    expect(result.effects[1]).toMatchObject({
      ruleId: "unknown.interpreter-code",
    });
    expect(result.effects[1].sourceSpan).toMatchObject({
      startByte: 7,
      endByte: 20,
    });
  });

  it("pwsh npm install is EXEC plus UNKNOWN", async () => {
    const result = await analyze("npm install");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual([
      "native.npm.exec",
      "unknown.npm-command",
    ]);
  });

  it("pwsh git add is EXEC plus UNKNOWN", async () => {
    const result = await analyze("git add .");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "unknown.git-subcommand",
    ]);
  });

  it("pwsh git pull without a visible URL is EXEC plus UNKNOWN", async () => {
    const result = await analyze("git pull origin main");
    expect(kinds(result)).toEqual(["EXEC", "UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["GIT_REMOTE"]);
  });
});

describe("pwsh git native rules", () => {
  it("pwsh git status reads the working tree", async () => {
    const result = await analyze("git status");
    expect(kinds(result)).toEqual(["READ", "EXEC"]);
    expect(result.effects[0]).toMatchObject({
      target: ".",
      targetKind: "directory",
      ruleId: "native.git.read",
      reason: "git status reads the working tree",
    });
    expect(result.effects[1]).toMatchObject({
      target: "git",
      ruleId: "native.git.exec",
    });
  });

  it("pwsh git log with flags still reads the working tree", async () => {
    const result = await analyze("git log --oneline");
    expect(kinds(result)).toEqual(["READ", "EXEC"]);
  });

  it("pwsh git clone fetches and writes", async () => {
    const result = await analyze(
      "git clone https://example.test/repo.git .\\vendor\\repo",
    );
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "native.git.network",
      "native.git.write",
    ]);
    expect(result.effects[1].target).toBe("https://example.test/repo.git");
    expect(result.effects[2].target).toBe("vendor\\repo");
    // T013-FIX-10: a clone destination is a directory, never a file
    // (Bash SF-B-18 pins the same directory form).
    expect(result.effects[2]).toMatchObject({
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
    });
  });

  it("pwsh git clone without a destination derives it from the URL", async () => {
    const result = await analyze("git clone https://example.test/repo.git");
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "native.git.network",
      "native.git.write",
    ]);
    expect(result.effects[2].target).toBe("repo");
    // T013-FIX-10: the derived destination is a directory, not a file.
    expect(result.effects[2]).toMatchObject({
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
    });
  });

  it("pwsh git clone derives the directory name without the .git suffix", async () => {
    const result = await analyze("git clone https://example.test/r.git");
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "native.git.network",
      "native.git.write",
    ]);
    expect(result.effects[2]).toMatchObject({
      target: "r",
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
    });
  });

  it("pwsh git clone with an explicit destination writes a directory", async () => {
    const result = await analyze(
      "git clone https://example.test/r.git .\\dest",
    );
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "native.git.network",
      "native.git.write",
    ]);
    expect(result.effects[2]).toMatchObject({
      target: "dest",
      targetKind: "directory",
      scope: "directory",
      certainty: "known",
    });
  });

  it("pwsh git clone with a pattern destination stays pattern/possible", async () => {
    const result = await analyze(
      "git clone https://example.test/r.git .\\de*",
    );
    expect(ruleIds(result)).toEqual([
      "native.git.exec",
      "native.git.network",
      "native.git.write",
    ]);
    expect(result.effects[2]).toMatchObject({
      target: "de*",
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
    });
  });

  it("pwsh git diff with a path argument is READ plus EXEC plus UNKNOWN", async () => {
    const result = await analyze("git diff .\\a.txt");
    expect(kinds(result)).toEqual(["READ", "EXEC", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual([
      "native.git.read",
      "native.git.exec",
      "unknown.git-path",
    ]);
    expect(unknownCodes(result)).toEqual(["GIT_PATH"]);
    expect(result.unknowns[0].message).toContain(".\\a.txt");
  });

  it("pwsh git status with a path argument is READ plus EXEC plus UNKNOWN", async () => {
    const result = await analyze("git status .\\a.txt");
    expect(kinds(result)).toEqual(["READ", "EXEC", "UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["GIT_PATH"]);
  });

  it("pwsh git log with a bare revision stays READ plus EXEC", async () => {
    const result = await analyze("git log main");
    expect(kinds(result)).toEqual(["READ", "EXEC"]);
    expect(result.unknowns).toEqual([]);
  });
});

describe("pwsh -WhatIf / -Confirm rules", () => {
  it("pwsh Remove-Item -WhatIf produces no DELETE, only UNKNOWN", async () => {
    const result = await analyze("Remove-Item -WhatIf .\\x");
    expect(result.isParseError).toBe(false);
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.whatif-preview"]);
    expect(unknownCodes(result)).toEqual(["WHATIF_PREVIEW"]);
  });

  it("pwsh Remove-Item -Confirm produces no DELETE, only UNKNOWN", async () => {
    const result = await analyze("Remove-Item -Confirm .\\x");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.confirm-required"]);
    expect(unknownCodes(result)).toEqual(["CONFIRM_REQUIRED"]);
  });

  it("pwsh Set-Content -WhatIf produces no WRITE, only UNKNOWN", async () => {
    const result = await analyze(
      'Set-Content -WhatIf -Path .\\a.txt -Value "hello"',
    );
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.whatif-preview"]);
  });

  it("pwsh New-Item -WhatIf produces no WRITE, only UNKNOWN", async () => {
    const result = await analyze(
      "New-Item -WhatIf -ItemType File -Path .\\a.txt",
    );
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["WHATIF_PREVIEW"]);
  });

  // The gate applies to every modelled cmdlet: -WhatIf is not a
  // parameter a read cmdlet accepts, so the plain READ is not
  // reported either (fail-closed, uniform with the mutating cmdlets).
  it("pwsh Get-Content -WhatIf produces no READ, only UNKNOWN", async () => {
    const result = await analyze("Get-Content -WhatIf .\\a.txt");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["WHATIF_PREVIEW"]);
  });

  it("pwsh Remove-Item without -WhatIf / -Confirm still deletes", async () => {
    const result = await analyze("Remove-Item .\\x");
    expect(result.unknowns).toEqual([]);
    expect(kinds(result)).toEqual(["DELETE"]);
  });
});

describe("pwsh cwd, variables and redirections", () => {
  it("pwsh Set-Location chain resolves later paths (SF-P-14)", async () => {
    const result = await analyze(
      "Set-Location .\\subdir; Get-Content .\\notes.txt",
    );
    expect(result.unknowns).toEqual([]);
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0]).toMatchObject({
      kind: "READ",
      target: "subdir\\notes.txt",
      ruleId: "pwsh.get-content.read",
      reason:
        "after Set-Location .\\subdir, notes.txt resolves under subdir/",
    });
  });

  it("pwsh cd alias is Set-Location", async () => {
    const result = await analyze("cd .\\subdir; Get-Content .\\notes.txt");
    expect(result.effects).toHaveLength(1);
    expect(result.effects[0].target).toBe("subdir\\notes.txt");
  });

  it("pwsh Set-Location to a dynamic target makes later paths UNKNOWN", async () => {
    const result = await analyze(
      "Set-Location $Dir; Get-Content .\\notes.txt",
    );
    // T013-FIX-06 (P0-06): the unresolved cd itself is now an UNKNOWN
    // instead of being silently swallowed; the later relative path
    // still fails closed on the unknown cwd.
    expect(kinds(result)).toEqual(["UNKNOWN", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual([
      "unknown.unresolved-variable",
      "unknown.unknown-cwd",
    ]);
    expect(unknownCodes(result)).toEqual([
      "UNRESOLVED_VARIABLE",
      "UNKNOWN_CWD",
    ]);
    expect(result.unknowns[0].message).toContain("$Dir");
  });

  it("pwsh Set-Location before && makes later paths UNKNOWN", async () => {
    const result = await analyze(
      "Set-Location .\\subdir && Get-Content .\\notes.txt",
    );
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["UNKNOWN_CWD"]);
  });

  it("pwsh absolute Set-Location resets an unreliable cwd", async () => {
    const result = await analyze(
      "Set-Location $Missing; Set-Location C:\\Users\\example.test\\other; Get-Content .\\f.txt",
    );
    // T013-FIX-06 (P0-06): the first, unresolvable cd is now an
    // UNKNOWN; the absolute cd still resets the cwd and the later
    // READ is unchanged.
    expect(unknownCodes(result)).toEqual(["UNRESOLVED_VARIABLE"]);
    expect(kinds(result)).toEqual(["UNKNOWN", "READ"]);
    expect(result.effects[1]).toMatchObject({
      kind: "READ",
      target: "..\\other\\f.txt",
      outsideWorkspace: true,
    });
  });

  it("pwsh piped Set-Location does not propagate the cwd update", async () => {
    const result = await analyze(
      "Set-Location .\\x | Get-Content .\\y.txt",
    );
    // T013-FIX-06 (P2-18): the piped cd is now a PIPELINE_CD UNKNOWN
    // aligned with Bash; the later relative path still fails closed.
    expect(kinds(result)).toEqual(["UNKNOWN", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual([
      "unknown.pipeline-cd",
      "unknown.unknown-cwd",
    ]);
    expect(unknownCodes(result)).toEqual(["PIPELINE_CD", "UNKNOWN_CWD"]);
  });

  it("pwsh Set-Location to an unresolved variable is UNKNOWN (T013-FIX-06 P0-06)", async () => {
    const cases = [
      "Set-Location $env:USERPROFILE",
      "Set-Location $UNSETVAR",
      "cd $env:USERPROFILE",
      "Set-Location -Path $UNSETVAR",
    ];
    for (const command of cases) {
      const result = await analyze(command);
      expect(kinds(result), command).toEqual(["UNKNOWN"]);
      expect(ruleIds(result), command).toEqual([
        "unknown.unresolved-variable",
      ]);
      expect(unknownCodes(result), command).toEqual([
        "UNRESOLVED_VARIABLE",
      ]);
    }
  });

  it("pwsh bare Set-Location is UNKNOWN_CWD (T013-FIX-06 P0-06)", async () => {
    const result = await analyze("Set-Location");
    expect(kinds(result)).toEqual(["UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.unknown-cwd"]);
    expect(unknownCodes(result)).toEqual(["UNKNOWN_CWD"]);
    expect(result.unknowns[0].message).toContain("home directory");
  });

  it("pwsh dangling -Path/-LiteralPath is a binding error, not a move home (T013-FIX-06 review F-04)", async () => {
    for (const command of [
      "Set-Location -Path",
      "Set-Location -LiteralPath",
    ]) {
      const result = await analyze(command);
      expect(kinds(result), command).toEqual(["UNKNOWN"]);
      expect(ruleIds(result), command).toEqual(["unknown.unknown-cwd"]);
      expect(unknownCodes(result), command).toEqual(["UNKNOWN_CWD"]);
      expect(result.unknowns[0].message, command).toContain(
        "was given no value",
      );
      expect(result.unknowns[0].message, command).not.toContain(
        "home directory",
      );
    }
  });

  it("pwsh Set-Location '$D' is LITERAL_DOLLAR, never the expanded location (T013-FIX-01 FIX1, review P2-3)", async () => {
    const result = await analyze("Set-Location '$D'; Get-Content .\\notes.txt", {
      variables: { D: "sub" },
    });
    expect(kinds(result)).toEqual(["UNKNOWN", "UNKNOWN"]);
    expect(ruleIds(result)).toEqual(["unknown.literal-dollar", "unknown.unknown-cwd"]);
    expect(unknownCodes(result)).toEqual(["LITERAL_DOLLAR", "UNKNOWN_CWD"]);
  });

  it("pwsh Set-Location in a pipeline is PIPELINE_CD (T013-FIX-06 P2-18)", async () => {
    const after = await analyze(
      "Get-Content .\\a.txt | Set-Location .\\sub",
    );
    expect(kinds(after)).toEqual(["READ", "UNKNOWN"]);
    expect(ruleIds(after)).toEqual([
      "pwsh.get-content.read",
      "unknown.pipeline-cd",
    ]);
    expect(unknownCodes(after)).toEqual(["PIPELINE_CD"]);
    const before = await analyze(
      "Set-Location .\\sub | Get-Content .\\a.txt",
    );
    expect(kinds(before)).toEqual(["UNKNOWN", "UNKNOWN"]);
    expect(unknownCodes(before)).toEqual(["PIPELINE_CD", "UNKNOWN_CWD"]);
  });

  it("pwsh Set-Location with a snapshot variable resolves later paths (T013-FIX-06)", async () => {
    const result = await analyze(
      "Set-Location $Dir; Get-Content .\\notes.txt",
      { variables: { Dir: ".\\subdir" } },
    );
    expect(result.unknowns).toEqual([]);
    expect(kinds(result)).toEqual(["READ"]);
    expect(result.effects[0]).toMatchObject({
      target: "subdir\\notes.txt",
      ruleId: "pwsh.get-content.read",
    });
  });

  it("pwsh Set-Location to ~ or an empty variable is UNKNOWN_CWD (T013-FIX-06)", async () => {
    const tilde = await analyze("Set-Location ~");
    expect(kinds(tilde)).toEqual(["UNKNOWN"]);
    expect(ruleIds(tilde)).toEqual(["unknown.unknown-cwd"]);
    expect(unknownCodes(tilde)).toEqual(["UNKNOWN_CWD"]);
    const empty = await analyze("Set-Location $EMPTY", {
      variables: { EMPTY: "" },
    });
    expect(kinds(empty)).toEqual(["UNKNOWN"]);
    expect(ruleIds(empty)).toEqual(["unknown.unknown-cwd"]);
    expect(unknownCodes(empty)).toEqual(["UNKNOWN_CWD"]);
  });

  it("pwsh variable snapshot resolves a path (SF-P-13)", async () => {
    const result = await analyze("Get-Content $FilePath > .\\copy.csv", {
      variables: { FilePath: ".\\data.csv" },
    });
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(result.effects[0]).toMatchObject({
      target: "data.csv",
      reason: "Get-Content reads data.csv via the $FilePath snapshot",
    });
    expect(result.effects[1]).toMatchObject({
      target: "copy.csv",
      ruleId: "pwsh.redirect.write",
    });
  });

  it("pwsh two statements each produce their own effect", async () => {
    const result = await analyze(
      "Get-Content .\\a.txt; Get-Content .\\b.txt",
    );
    expect(kinds(result)).toEqual(["READ", "READ"]);
    expect(result.effects.map((fx) => fx.target)).toEqual([
      "a.txt",
      "b.txt",
    ]);
    expect(result.effects.map((fx) => fx.id)).toEqual(["e1", "e2"]);
  });

  it("pwsh output redirection writes the file", async () => {
    const result = await analyze("Get-Content .\\a.txt > .\\out.txt");
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(result.effects[1]).toMatchObject({
      target: "out.txt",
      ruleId: "pwsh.redirect.write",
      reason: "output redirection writes out.txt",
    });
  });

  it("pwsh append redirection writes the file", async () => {
    const result = await analyze("Get-Content .\\a.txt >> .\\out.txt");
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(result.effects[1].ruleId).toBe("pwsh.redirect.write");
  });

  it("pwsh 2> redirection writes the stderr file", async () => {
    const result = await analyze("Get-Content .\\a.txt 2> .\\err.txt");
    expect(kinds(result)).toEqual(["READ", "WRITE"]);
    expect(result.effects[1]).toMatchObject({
      target: "err.txt",
      ruleId: "pwsh.redirect.write",
    });
  });

  it("pwsh 2>&1 is a stream merge, not a file write", async () => {
    const result = await analyze("Get-Content .\\a.txt 2>&1");
    expect(kinds(result)).toEqual(["READ"]);
    expect(result.unknowns).toEqual([]);
  });

  it("pwsh redirection to an unresolved variable is UNKNOWN", async () => {
    const result = await analyze("Get-Content .\\a.txt > $Out");
    expect(kinds(result)).toEqual(["READ", "UNKNOWN"]);
    expect(unknownCodes(result)).toEqual(["UNRESOLVED_VARIABLE"]);
  });

  it("pwsh posix platform resolves posix paths", async () => {
    const result = await analyze("Get-Content ./README.md", {
      platform: "posix",
      cwd: POSIX_CWD,
    });
    expect(result.effects[0]).toMatchObject({
      target: "README.md",
      outsideWorkspace: false,
    });
  });
});

describe("pwsh determinism, limits and rule table", () => {
  it("pwsh same input twice is deep-equal", async () => {
    const command =
      "Set-Location .\\subdir; Get-Content .\\notes.txt | Out-File .\\b.txt";
    const first = await analyze(command);
    const second = await analyze(command);
    expect(second).toEqual(first);
  });

  it("pwsh input over 64 KiB is a parse error", async () => {
    const command = "Get-Content " + "x".repeat(70_000);
    const result = await analyze(command);
    expect(result.isParseError).toBe(true);
    expect(result.effects).toEqual([]);
    expect(result.unknowns).toHaveLength(1);
    expect(result.unknowns[0].reasonCode).toBe("PARSE_ERROR");
    expect(result.unknowns[0].message).toContain("64 KiB");
  });

  it("pwsh every emitted ruleId is in the PWSH_RULES table", async () => {
    const commands = [
      "Get-Content .\\a.txt",
      "Get-ChildItem .\\src -Recurse",
      "Test-Path .\\a.txt",
      "Get-Location",
      "Set-Content .\\a.txt -Value x",
      "Add-Content .\\a.txt x",
      "Get-Content .\\a.txt | Out-File .\\b.txt",
      "Get-ChildItem .\\d | Export-Csv .\\r.csv",
      "Remove-Item .\\a.txt",
      "Copy-Item .\\a.txt .\\b.txt",
      "Move-Item .\\a.txt .\\b.txt",
      "New-Item -ItemType File -Path .\\a.txt",
      "Invoke-WebRequest https://example.test/a -OutFile .\\a.zip",
      "Invoke-RestMethod https://example.test/a",
      "Start-Process notepad",
      'Invoke-Expression "x"',
      "powershell -EncodedCommand eA==",
      "& $cmd",
      "unknowncmd",
      "git status",
      "git diff .\\a.txt",
      "git clone https://example.test/r.git",
      "Remove-Item -WhatIf .\\x",
      "Remove-Item -Confirm .\\x",
      "New-Item -ItemType File -Path .\\dir -Name child.txt",
      "npm install",
      "python -c \"x\"",
      "Get-Content .\\a.txt > .\\b.txt",
    ];
    for (const command of commands) {
      const result = await analyze(command);
      for (const effect of result.effects) {
        expect(
          Object.prototype.hasOwnProperty.call(PWSH_RULES, effect.ruleId),
          `${command} emitted unlisted ruleId ${effect.ruleId}`,
        ).toBe(true);
        expect(PWSH_RULES[effect.ruleId].kind).toBe(effect.kind);
      }
    }
    for (const ruleId of [
      "pwsh.get-content.read",
      "pwsh.remove-item.delete",
      "pwsh.invoke-webrequest.network",
      "pwsh.invoke-webrequest.write",
      "pwsh.start-process.exec",
      "pwsh.invoke-expression.exec",
      "native.git.read",
      "native.git.exec",
    ]) {
      expect(PWSH_RULES[ruleId]).toBeDefined();
    }
  });
});
