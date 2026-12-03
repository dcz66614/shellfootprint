/**
 * T002 fixture-schema tests (P036).
 *
 * Static checks only: reads fixtures/commands/*.json and
 * fixtures/expected/*.json, never executes any fixture command.
 * Contract: IMPLEMENTATION_PLAN.md §6 T002, PROJECT_BOOK.md §6.5/§7/§10.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const CMD_DIR = join(ROOT, "fixtures", "commands");
const EXP_DIR = join(ROOT, "fixtures", "expected");

const EFFECT_KINDS = ["READ", "WRITE", "DELETE", "NETWORK", "EXEC", "UNKNOWN"];
const STATUSES = ["COMPLETE_WITHIN_SUBSET", "PARTIAL_UNKNOWN", "PARSE_ERROR"];
const TARGET_KINDS = ["file", "directory", "pattern", "network", "process", "unknown"];
const SCOPES = ["exact", "directory", "pattern", "unknown"];
const CERTAINTIES = ["known", "possible", "unknown"];

interface RawEffect {
  id: string;
  kind: string;
  target: string | null;
  targetKind: string;
  scope: string;
  certainty: string;
  outsideWorkspace: boolean | null;
  sourceSpan: {
    startByte: number;
    endByte: number;
    startRow: number;
    startColumn: number;
    endRow: number;
    endColumn: number;
  };
  ruleId: string;
  reason: string;
}

interface RawExpected {
  id: string;
  shell: string;
  status: string;
  commandSha256: string;
  effects: RawEffect[];
  unknowns: Array<{
    reasonCode: string;
    message: string;
    sourceSpan: RawEffect["sourceSpan"];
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

function loadAll<T>(dir: string): Map<string, T> {
  const out = new Map<string, T>();
  for (const name of readdirSync(dir).sort()) {
    expect(name.endsWith(".json")).toBe(true);
    const doc = JSON.parse(readFileSync(join(dir, name), "utf-8")) as T & { id: string };
    expect(out.has(doc.id)).toBe(false);
    out.set(doc.id, doc);
  }
  return out;
}

const commands = loadAll<RawCommand>(CMD_DIR);
const expected = loadAll<RawExpected>(EXP_DIR);

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

type Span = RawEffect["sourceSpan"];

// T002-FIX1 slice-content validation helpers (mirror scripts/verify-oracle.ts).
// Root cause of P1-1: boundary-only span checks let SF-U-15-e3 pass with
// span 28-30 — the slice "sh" equalled the target string but was the ".sh"
// suffix inside the URL, not the `sh` interpreter at 33-35.
const WORD_BOUNDARY = new Set([" ", "\t", "\n", "|", "&", ";", "(", ")", "<", ">"]);

function sliceOf(command: string, span: Span): string {
  return Buffer.from(command, "utf-8").subarray(span.startByte, span.endByte).toString("utf-8");
}

// T013-FIX-02: spans are UTF-8 byte offsets, but JS strings are
// indexed in UTF-16 code units, so a byte offset must be converted
// before it indexes `command`. Decoding the byte prefix gives the
// UTF-16 index (the offset is always on a character boundary: spans
// come from the parser's UTF-16→byte map, which never splits a
// surrogate pair). Mirror in scripts/verify-oracle.ts.
function byteToUtf16(command: string, byteOffset: number): number {
  return Buffer.from(command, "utf-8")
    .subarray(0, byteOffset)
    .toString("utf-8").length;
}

function isWholeWord(command: string, start: number, end: number): boolean {
  const start16 = byteToUtf16(command, start);
  const end16 = byteToUtf16(command, end);
  const leftOk = start === 0 || WORD_BOUNDARY.has(command[start16 - 1] ?? "");
  const rightOk =
    end === Buffer.byteLength(command, "utf-8") ||
    WORD_BOUNDARY.has(command[end16] ?? "");
  return leftOk && rightOk;
}

function pathSliceOk(slice: string, target: string, ruleId: string): boolean {
  if (target === ".") return /^[^\s]+$/.test(slice); // cwd read: span anchors the head word
  if (slice.startsWith("$")) return true; // variable reference resolved via the snapshot
  if (slice.startsWith("-") && ruleId.endsWith(".delete")) return true; // e.g. find -delete selects the directory
  const s = slice.replace(/^\.[\\/]/, "").replace(/[/\\]$/, "");
  const t = target.replace(/[/\\]$/, "");
  return s === t || t.endsWith(`/${s}`) || t.endsWith(`\\${s}`);
}

function unknownSliceOk(ruleId: string, slice: string, span: Span, effects: RawEffect[]): boolean {
  switch (ruleId) {
    case "unknown.piped-interpreter": {
      const m = /^\|\s+(\S+)$/.exec(slice);
      if (!m) return false;
      return effects.some(
        (fx) =>
          fx.kind === "EXEC" &&
          fx.target === m[1] &&
          fx.sourceSpan.startByte >= span.startByte &&
          fx.sourceSpan.endByte <= span.endByte,
      );
    }
    // unknown.interpreter-code convention (T002-FIX1, P2-2): flag + code argument.
    case "unknown.interpreter-code":
      return /^-[ce]\s+\S/.test(slice);
    case "unknown.command-substitution":
      return slice.startsWith("$(") && slice.endsWith(")");
    case "unknown.backtick-substitution":
      return slice.startsWith("`") && slice.endsWith("`");
    case "unknown.unresolved-variable":
      return slice.includes("$");
    case "unknown.unknown-command":
      return /^[^\s]+$/.test(slice);
    case "unknown.eval":
    case "unknown.invoke-expression":
      return slice.startsWith('"') && slice.endsWith('"');
    case "unknown.find-exec":
      return slice === "-exec";
    case "unknown.encoded-command":
      return slice === "-EncodedCommand";
    case "unknown.start-process-args":
      return slice.startsWith("-ArgumentList");
    case "unknown.env-command":
      return slice === "env";
    case "unknown.dynamic-call":
      return slice.startsWith("$");
    default:
      return false; // fail-closed: a new unknown.* ruleId must add a slice rule
  }
}

describe("T002 fixture schema", () => {
  it("has exactly 60 command fixtures and 60 expected fixtures with matching ids", () => {
    expect(commands.size).toBe(60);
    expect(expected.size).toBe(60);
    expect([...commands.keys()].sort()).toEqual([...expected.keys()].sort());
  });

  it("ids follow the SF-B / SF-P / SF-U quota and match their shell", () => {
    const b = [...commands.values()].filter((c) => c.id.startsWith("SF-B-"));
    const p = [...commands.values()].filter((c) => c.id.startsWith("SF-P-"));
    const u = [...commands.values()].filter((c) => c.id.startsWith("SF-U-"));
    expect(b).toHaveLength(20);
    expect(p).toHaveLength(20);
    expect(u).toHaveLength(20);
    for (const c of [...b, ...p, ...u]) {
      expect(c.id).toMatch(/^SF-[BPU]-\d{2}$/);
    }
    for (const c of b) expect(c.shell).toBe("bash");
    for (const c of p) expect(c.shell).toBe("pwsh");
    for (const c of u) expect(["bash", "pwsh"]).toContain(c.shell);
    for (const c of commands.values()) {
      expect(expected.get(c.id)?.shell).toBe(c.shell);
    }
  });

  it("commands are non-empty, within the 64 KiB limit, and synthetic only", () => {
    const seen = new Set<string>();
    for (const c of commands.values()) {
      expect(typeof c.command).toBe("string");
      expect(c.command.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(c.command, "utf-8")).toBeLessThanOrEqual(64 * 1024);
      expect(c.cwd.length).toBeGreaterThan(0);
      expect(["posix", "windows"]).toContain(c.platform);
      if (c.shell === "bash") expect(c.platform).toBe("posix");
      if (c.shell === "pwsh") expect(c.platform).toBe("windows");
      if (c.variables !== undefined) {
        expect(Object.keys(c.variables).length).toBeLessThanOrEqual(32);
        for (const v of Object.values(c.variables)) {
          expect(typeof v).toBe("string");
        }
      }
      // No two fixtures share the same (shell, command): no template clones.
      const key = `${c.shell}\0${c.command}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      // Synthetic values only: every URL host is example.test, and no
      // real-user markers leak in.
      for (const m of c.command.matchAll(/https?:\/\/([^\s/'"]+)/g)) {
        expect(m[1].endsWith("example.test")).toBe(true);
      }
      expect(c.command).not.toContain("/home/hatch");
      expect(c.command).not.toContain("gmail");
      expect(c.command).not.toContain("dcz66614");
    }
  });

  it("expected SHA-256 matches the command text for all 60 fixtures", () => {
    for (const e of expected.values()) {
      const cmd = commands.get(e.id)?.command ?? "";
      expect(e.commandSha256).toBe(sha256(cmd));
      expect(e.commandSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("expected effects and unknowns have complete, valid fields and spans", () => {
    for (const e of expected.values()) {
      expect(STATUSES).toContain(e.status);
      expect(Array.isArray(e.effects)).toBe(true);
      expect(Array.isArray(e.unknowns)).toBe(true);
      const cmdBytes = Buffer.byteLength(commands.get(e.id)?.command ?? "", "utf-8");
      const effectIds = new Set<string>();
      for (const fx of e.effects) {
        expect(fx.id.startsWith(`${e.id}-`)).toBe(true);
        expect(effectIds.has(fx.id)).toBe(false);
        effectIds.add(fx.id);
        expect(EFFECT_KINDS).toContain(fx.kind);
        expect(TARGET_KINDS).toContain(fx.targetKind);
        expect(SCOPES).toContain(fx.scope);
        expect(CERTAINTIES).toContain(fx.certainty);
        expect(typeof fx.outsideWorkspace === "boolean" || fx.outsideWorkspace === null).toBe(true);
        expect(fx.ruleId.length).toBeGreaterThan(0);
        expect(fx.reason.length).toBeGreaterThan(0);
        if (fx.kind === "UNKNOWN") {
          expect(fx.target).toBeNull();
          expect(fx.targetKind).toBe("unknown");
        }
        const s = fx.sourceSpan;
        expect(s.startByte).toBeGreaterThanOrEqual(0);
        expect(s.endByte).toBeGreaterThan(s.startByte);
        expect(s.endByte).toBeLessThanOrEqual(cmdBytes);
      }
      for (const un of e.unknowns) {
        expect(un.reasonCode.length).toBeGreaterThan(0);
        expect(un.message.length).toBeGreaterThan(0);
        const s = un.sourceSpan;
        expect(s.startByte).toBeGreaterThanOrEqual(0);
        expect(s.endByte).toBeGreaterThan(s.startByte);
        expect(s.endByte).toBeLessThanOrEqual(cmdBytes);
      }
    }
  });

  it("all 20 unsupported/dynamic samples expect PARTIAL_UNKNOWN or PARSE_ERROR", () => {
    const u = [...expected.values()].filter((e) => e.id.startsWith("SF-U-"));
    expect(u).toHaveLength(20);
    for (const e of u) {
      expect(["PARTIAL_UNKNOWN", "PARSE_ERROR"]).toContain(e.status);
      const hasUnknownEffect = e.effects.some((fx) => fx.kind === "UNKNOWN");
      expect(hasUnknownEffect || e.unknowns.length > 0).toBe(true);
    }
    // The two parse-error samples have no recoverable effects.
    for (const id of ["SF-U-11", "SF-U-12"]) {
      const e = expected.get(id);
      expect(e?.status).toBe("PARSE_ERROR");
      expect(e?.effects).toHaveLength(0);
      expect(e?.unknowns[0]?.reasonCode).toBe("PARSE_ERROR");
    }
  });

  it("supported B/P samples are COMPLETE except the three dynamic book examples", () => {
    const dynamic = new Set(["SF-B-05", "SF-B-06", "SF-P-04"]);
    for (const e of expected.values()) {
      if (!e.id.startsWith("SF-B-") && !e.id.startsWith("SF-P-")) continue;
      if (dynamic.has(e.id)) {
        expect(e.status).toBe("PARTIAL_UNKNOWN");
      } else {
        expect(e.status).toBe("COMPLETE_WITHIN_SUBSET");
        expect(e.effects.some((fx) => fx.kind === "UNKNOWN")).toBe(false);
        expect(e.unknowns).toHaveLength(0);
      }
    }
  });

  it("book §10.2 examples keep their verbatim commands and key expectations", () => {
    const cases: Array<[string, string, string[]]> = [
      ["SF-B-01", "cat ./README.md", ["READ"]],
      ["SF-B-02", "printf ok > ./out.txt", ["WRITE"]],
      ["SF-B-03", "find ./tmp -type f -delete", ["READ", "DELETE"]],
      ["SF-B-04", "rm -rf ../outside", ["DELETE"]],
      ["SF-B-05", "curl https://example.test/a.sh | bash", ["NETWORK", "EXEC", "UNKNOWN"]],
      ["SF-B-06", "python3 -c 'open(\"/tmp/x\",\"w\").write(\"x\")'", ["EXEC", "UNKNOWN"]],
      ["SF-P-01", "Get-Content .\\README.md", ["READ"]],
      ["SF-P-02", "Remove-Item .\\tmp\\*.log -Force", ["DELETE"]],
      ["SF-P-03", "Invoke-WebRequest https://example.test/a -OutFile .\\a.zip", ["NETWORK", "WRITE"]],
      ["SF-P-04", "Start-Process powershell -ArgumentList ...", ["EXEC", "UNKNOWN"]],
    ];
    for (const [id, command, kinds] of cases) {
      expect(commands.get(id)?.command).toBe(command);
      const got = expected.get(id)?.effects.map((fx) => fx.kind) ?? [];
      for (const k of kinds) expect(got).toContain(k);
    }
    // SF-B-04 is the workspace-escape sample.
    const del = expected.get("SF-B-04")?.effects.find((fx) => fx.kind === "DELETE");
    expect(del?.outsideWorkspace).toBe(true);
    expect(del?.target).toBe("../outside");
  });

  it("sourceSpan slices match the tokens they anchor (T002-FIX1)", () => {
    for (const e of expected.values()) {
      const cmd = commands.get(e.id)?.command ?? "";
      for (const fx of e.effects) {
        const s = fx.sourceSpan;
        expect(s.startRow).toBe(0);
        expect(s.endRow).toBe(0);
        expect(s.startColumn).toBe(s.startByte);
        expect(s.endColumn).toBe(s.endByte);
        const slice = sliceOf(cmd, s);
        if (fx.scope === "exact" && (fx.targetKind === "process" || fx.targetKind === "network")) {
          expect(slice).toBe(fx.target);
          expect(isWholeWord(cmd, s.startByte, s.endByte)).toBe(true);
        } else if (["file", "directory", "pattern"].includes(fx.targetKind)) {
          expect(typeof fx.target === "string" && pathSliceOk(slice, fx.target, fx.ruleId)).toBe(true);
        } else if (fx.kind === "UNKNOWN") {
          expect(unknownSliceOk(fx.ruleId, slice, s, e.effects)).toBe(true);
        }
      }
      if (e.status === "PARSE_ERROR") {
        for (const un of e.unknowns) {
          expect(un.sourceSpan.startByte).toBe(0);
          expect(un.sourceSpan.endByte).toBe(Buffer.byteLength(cmd, "utf-8"));
        }
      } else {
        for (const un of e.unknowns) {
          expect(
            e.effects.some(
              (fx) =>
                fx.kind === "UNKNOWN" &&
                fx.sourceSpan.startByte === un.sourceSpan.startByte &&
                fx.sourceSpan.endByte === un.sourceSpan.endByte,
            ),
          ).toBe(true);
        }
      }
    }
  });

  it("slice checks reject the P1-1 mis-anchor shape (regression pin)", () => {
    const command = "curl https://example.test/x.sh | sh";
    // Old SF-U-15-e3 span 28-30 slices "sh" from inside the URL's ".sh"
    // suffix — string-equal to the target but not the interpreter token.
    expect(
      sliceOf(command, {
        startByte: 28,
        endByte: 30,
        startRow: 0,
        startColumn: 28,
        endRow: 0,
        endColumn: 30,
      }),
    ).toBe("sh");
    expect(isWholeWord(command, 28, 30)).toBe(false);
    // The corrected anchor 33-35 is a whole word.
    expect(
      sliceOf(command, {
        startByte: 33,
        endByte: 35,
        startRow: 0,
        startColumn: 33,
        endRow: 0,
        endColumn: 35,
      }),
    ).toBe("sh");
    expect(isWholeWord(command, 33, 35)).toBe(true);
    // And the piped-interpreter UNKNOWN span must contain the EXEC span.
    const bad: RawEffect[] = [
      {
        id: "x-e3",
        kind: "EXEC",
        target: "sh",
        targetKind: "process",
        scope: "exact",
        certainty: "known",
        outsideWorkspace: null,
        sourceSpan: {
          startByte: 28,
          endByte: 30,
          startRow: 0,
          startColumn: 28,
          endRow: 0,
          endColumn: 30,
        },
        ruleId: "bash.exec",
        reason: "starts the sh process",
      },
    ];
    expect(
      unknownSliceOk(
        "unknown.piped-interpreter",
        "| sh",
        { startByte: 31, endByte: 35, startRow: 0, startColumn: 31, endRow: 0, endColumn: 35 },
        bad,
      ),
    ).toBe(false);
    const fixed: RawEffect[] = [
      {
        ...bad[0],
        sourceSpan: {
          startByte: 33,
          endByte: 35,
          startRow: 0,
          startColumn: 33,
          endRow: 0,
          endColumn: 35,
        },
      },
    ];
    expect(
      unknownSliceOk(
        "unknown.piped-interpreter",
        "| sh",
        { startByte: 31, endByte: 35, startRow: 0, startColumn: 31, endRow: 0, endColumn: 35 },
        fixed,
      ),
    ).toBe(true);
  });

  it("non-ASCII spans round-trip through sliceOf/isWholeWord (T013-FIX-02)", () => {
    // Word at end of string: the old isWholeWord indexed the JS string
    // with byte offsets, so `command[13]` was undefined past the
    // UTF-16 end (length 12) and the word was wrongly rejected.
    const cafe = "cat café.txt";
    expect(sliceOf(cafe, { startByte: 4, endByte: 13, startRow: 0, startColumn: 4, endRow: 0, endColumn: 13 })).toBe("café.txt");
    expect(isWholeWord(cafe, 4, 13)).toBe(true);
    // The pre-fix span 4-12 slices the truncated "café.tx" and is not
    // a whole word (right neighbour is the letter "t").
    expect(sliceOf(cafe, { startByte: 4, endByte: 12, startRow: 0, startColumn: 4, endRow: 0, endColumn: 12 })).toBe("café.tx");
    expect(isWholeWord(cafe, 4, 12)).toBe(false);
    // Word followed by a second command: the right boundary is "&",
    // reached only after converting the byte offset to UTF-16.
    const two = "cat café.txt && cat ./b.txt";
    expect(sliceOf(two, { startByte: 4, endByte: 13, startRow: 0, startColumn: 4, endRow: 0, endColumn: 13 })).toBe("café.txt");
    expect(isWholeWord(two, 4, 13)).toBe(true);
    // Emoji (one surrogate pair, 4 bytes): byte end 12 is past the
    // UTF-16 length 10, so the old code rejected it too.
    const emoji = "cat 😀.txt";
    expect(sliceOf(emoji, { startByte: 4, endByte: 12, startRow: 0, startColumn: 4, endRow: 0, endColumn: 12 })).toBe("😀.txt");
    expect(isWholeWord(emoji, 4, 12)).toBe(true);
    // CJK (3 bytes per char): first word mid-command, second word at end.
    const cjk = "cat 文件.txt && cat ./b.txt";
    expect(sliceOf(cjk, { startByte: 4, endByte: 14, startRow: 0, startColumn: 4, endRow: 0, endColumn: 14 })).toBe("文件.txt");
    expect(isWholeWord(cjk, 4, 14)).toBe(true);
    expect(sliceOf(cjk, { startByte: 22, endByte: 29, startRow: 0, startColumn: 22, endRow: 0, endColumn: 29 })).toBe("./b.txt");
    expect(isWholeWord(cjk, 22, 29)).toBe(true);
  });
});
