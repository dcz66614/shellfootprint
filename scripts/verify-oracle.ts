/**
 * T002 verify:oracle — static oracle self-check (P036).
 *
 * Run: `npm run verify:oracle` (node scripts/verify-oracle.ts).
 * Static only: reads fixtures/*.json, hashes command strings, and checks
 * counts, id uniqueness, SHA-256, status consistency and rule-family
 * consistency against PROJECT_BOOK.md §6.5. It never executes, parses
 * as a shell, or otherwise runs any fixture command.
 *
 * Exit 0 when every check passes, 1 otherwise.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const CMD_DIR = join(ROOT, "fixtures", "commands");
const EXP_DIR = join(ROOT, "fixtures", "expected");

/** Book §6.5 rule families: head command -> allowed effect kinds. */
const BASH_RULES: Record<string, string[]> = {
  cat: ["READ", "EXEC"],
  printf: ["WRITE"],
  find: ["READ", "DELETE", "EXEC", "UNKNOWN"],
  rm: ["DELETE", "EXEC", "UNKNOWN"],
  curl: ["NETWORK", "EXEC", "UNKNOWN"],
  python3: ["EXEC", "UNKNOWN"],
  head: ["READ", "EXEC"],
  grep: ["READ", "EXEC"],
  mkdir: ["WRITE", "EXEC"],
  touch: ["WRITE", "EXEC"],
  cp: ["READ", "WRITE", "EXEC"],
  mv: ["READ", "WRITE", "DELETE", "EXEC"],
  wc: ["READ", "WRITE", "EXEC"],
  echo: ["WRITE", "UNKNOWN"],
  cd: ["READ", "EXEC"],
  git: ["READ", "WRITE", "NETWORK", "EXEC"],
  wget: ["NETWORK", "WRITE", "EXEC", "UNKNOWN"],
  tee: ["READ", "WRITE", "EXEC"],
  eval: ["EXEC", "UNKNOWN"],
  node: ["EXEC", "UNKNOWN"],
  bash: ["EXEC", "UNKNOWN"],
  sh: ["EXEC", "UNKNOWN"],
  env: ["UNKNOWN"],
};

const PWSH_RULES: Record<string, string[]> = {
  "Get-Content": ["READ"],
  "Remove-Item": ["DELETE", "UNKNOWN"],
  "Invoke-WebRequest": ["NETWORK", "WRITE"],
  "Start-Process": ["EXEC", "UNKNOWN"],
  "Set-Content": ["WRITE"],
  "Add-Content": ["WRITE"],
  "Get-ChildItem": ["READ"],
  "Copy-Item": ["READ", "WRITE"],
  "Move-Item": ["READ", "WRITE", "DELETE"],
  "New-Item": ["WRITE"],
  "Out-File": ["WRITE"],
  "Test-Path": ["READ"],
  "Set-Location": ["READ"],
  "Invoke-RestMethod": ["NETWORK"],
  "Export-Csv": ["WRITE"],
  "Get-Location": ["READ"],
  git: ["READ", "WRITE", "NETWORK", "EXEC"],
  "Invoke-Expression": ["EXEC", "UNKNOWN"],
  powershell: ["EXEC", "UNKNOWN"],
  "Where-Object": ["READ", "UNKNOWN"],
};

const failures: string[] = [];
let checks = 0;

function check(ok: boolean, message: string): void {
  checks += 1;
  if (!ok) failures.push(message);
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

function loadDir(dir: string): Map<string, any> {
  const out = new Map<string, any>();
  for (const name of readdirSync(dir).sort()) {
    const doc = JSON.parse(readFileSync(join(dir, name), "utf-8"));
    check(!out.has(doc.id), `${dir}: duplicate id ${doc.id}`);
    out.set(doc.id, doc);
  }
  return out;
}

/** Split a command into simple-command segments and return head words. */
function headsOf(command: string): string[] {
  return command
    .split(/\s*(?:&&|\|\||;|\|)\s*/)
    .map((seg) => seg.trim().replace(/^&\s+/, ""))
    .filter((seg) => seg.length > 0)
    .map((seg) => seg.split(/\s+/)[0] ?? "");
}

/* ------------------------------------------------------------------ */
/* T002-FIX1 slice-content validation (P1-1 root cause).               */
/*                                                                     */
/* Boundary-only span checks let SF-U-15-e3 pass with span 28-30:    */
/* the slice "sh" equalled the target string, but it was the ".sh"   */
/* suffix inside the URL, not the `sh` interpreter at 33-35. So in   */
/* addition to 0 <= start < end <= length, every span must also      */
/* slice to the token it claims to anchor.                            */
/*                                                                     */
/* - scope "exact" + targetKind process/network: slice must equal    */
/*   the target AND be a whole word (boundary on both sides), so a   */
/*   coincidental substring match inside another token fails.        */
/* - file/directory/pattern targets: targets are cwd-normalised, so  */
/*   the slice must be the literal path token the target derives    */
/*   from: equal after stripping a leading "./" or ".\" and a       */
/*   trailing "/" / "\", a suffix of the target after a path        */
/*   separator, a "$VAR" reference resolved via the snapshot, the    */
/*   head word when the target is "." (cwd read), or a "-delete"    */
/*   flag anchor for directory DELETE effects.                       */
/* - UNKNOWN effects: per-ruleId slice shapes (unknownSliceOk);     */
/*   unknown.piped-interpreter must slice "| <interp>" where        */
/*   <interp> is the target of an EXEC effect in the same fixture   */
/*   whose span lies inside the UNKNOWN span.                        */
/* - every unknowns[] entry must mirror an UNKNOWN effect span,     */
/*   except PARSE_ERROR fixtures whose entry spans the whole cmd.    */
/* - all commands are single-line: row 0, column == byte offset.     */
/* ------------------------------------------------------------------ */

const WORD_BOUNDARY = new Set([" ", "\t", "\n", "|", "&", ";", "(", ")", "<", ">"]);

function sliceOf(command: string, span: { startByte: number; endByte: number }): string {
  return Buffer.from(command, "utf-8").subarray(span.startByte, span.endByte).toString("utf-8");
}

// T013-FIX-02: spans are UTF-8 byte offsets, but JS strings are
// indexed in UTF-16 code units, so a byte offset must be converted
// before it indexes `command`. Decoding the byte prefix gives the
// UTF-16 index (the offset is always on a character boundary: spans
// come from the parser's UTF-16→byte map, which never splits a
// surrogate pair). Mirror in tests/fixtures/fixtures-schema.test.ts.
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

function unknownSliceOk(
  ruleId: string,
  slice: string,
  span: { startByte: number; endByte: number },
  effects: any[],
): boolean {
  switch (ruleId) {
    case "unknown.piped-interpreter": {
      const m = /^\|\s+(\S+)$/.exec(slice);
      if (!m) return false;
      // The interpreter token must be the target of an EXEC effect whose
      // span lies inside this UNKNOWN span (catches the P1-1 shape where
      // the EXEC span pointed at ".sh" inside the URL instead).
      return effects.some(
        (fx: any) =>
          fx.kind === "EXEC" &&
          fx.target === m[1] &&
          fx.sourceSpan.startByte >= span.startByte &&
          fx.sourceSpan.endByte <= span.endByte,
      );
    }
    // unknown.interpreter-code convention (T002-FIX1, P2-2): flag + code
    // argument, e.g. `-c "import sys"` — the unknown side effects come
    // from the code argument, not the flag alone (book §6.2).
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

function main(): void {
  const commands = loadDir(CMD_DIR);
  const expected = loadDir(EXP_DIR);

  check(commands.size === 60, `expected 60 command fixtures, got ${commands.size}`);
  check(expected.size === 60, `expected 60 expected fixtures, got ${expected.size}`);
  for (const id of commands.keys()) {
    check(expected.has(id), `missing expected fixture for ${id}`);
  }
  for (const id of expected.keys()) {
    check(commands.has(id), `missing command fixture for ${id}`);
  }

  const statusCount: Record<string, number> = {};
  const allEffectIds = new Set<string>();

  for (const [id, cmd] of commands) {
    const exp = expected.get(id);
    if (!exp) continue;
    statusCount[exp.status] = (statusCount[exp.status] ?? 0) + 1;

    check(exp.shell === cmd.shell, `${id}: shell mismatch between command and expected`);
    check(
      exp.commandSha256 === sha256(cmd.command),
      `${id}: commandSha256 mismatch (expected ${sha256(cmd.command)}, got ${exp.commandSha256})`,
    );
    check(
      ["COMPLETE_WITHIN_SUBSET", "PARTIAL_UNKNOWN", "PARSE_ERROR"].includes(exp.status),
      `${id}: invalid status ${exp.status}`,
    );

    const hasUnknownEffect = exp.effects.some((f: any) => f.kind === "UNKNOWN");
    if (exp.status === "COMPLETE_WITHIN_SUBSET") {
      check(!hasUnknownEffect, `${id}: COMPLETE but has an UNKNOWN effect`);
      check(exp.unknowns.length === 0, `${id}: COMPLETE but has unknown entries`);
    } else if (exp.status === "PARTIAL_UNKNOWN") {
      check(
        hasUnknownEffect || exp.unknowns.length > 0,
        `${id}: PARTIAL_UNKNOWN but no UNKNOWN effect or unknown entry`,
      );
    } else {
      check(exp.effects.length === 0, `${id}: PARSE_ERROR but has effects`);
      check(exp.unknowns.length > 0, `${id}: PARSE_ERROR but no unknown entry`);
    }

    for (const fx of exp.effects) {
      check(!allEffectIds.has(fx.id), `${id}: duplicate effect id ${fx.id}`);
      allEffectIds.add(fx.id);
      const prefix = fx.ruleId.split(".")[0];
      const allowedPrefixes =
        cmd.shell === "bash" ? ["bash", "native", "unknown"] : ["pwsh", "native", "unknown"];
      check(
        allowedPrefixes.includes(prefix),
        `${id}: ruleId ${fx.ruleId} prefix does not match shell ${cmd.shell}`,
      );
      // Scope/target consistency.
      if (typeof fx.target === "string" && fx.target.includes("*")) {
        check(fx.scope === "pattern", `${id}: glob target ${fx.target} must have scope pattern`);
      }
      if (typeof fx.target === "string" && /^\.\.[\\/]/.test(fx.target)) {
        check(fx.outsideWorkspace === true, `${id}: ${fx.target} must be outsideWorkspace`);
      } else if (
        fx.targetKind === "file" ||
        fx.targetKind === "directory" ||
        fx.targetKind === "pattern"
      ) {
        check(fx.outsideWorkspace === false, `${id}: ${fx.target} must be inside the workspace`);
      } else {
        check(
          fx.outsideWorkspace === null,
          `${id}: ${fx.targetKind} target must have outsideWorkspace null`,
        );
      }
    }

    // T002-FIX1: slice-content validation (see helpers above).
    for (const fx of exp.effects) {
      const s = fx.sourceSpan;
      check(
        s.startRow === 0 &&
          s.endRow === 0 &&
          s.startColumn === s.startByte &&
          s.endColumn === s.endByte,
        `${id}: ${fx.id} span rows/columns must match byte offsets (single-line command)`,
      );
      const slice = sliceOf(cmd.command, s);
      if (fx.scope === "exact" && (fx.targetKind === "process" || fx.targetKind === "network")) {
        check(
          slice === fx.target,
          `${id}: ${fx.id} slice ${JSON.stringify(slice)} != target ${JSON.stringify(fx.target)}`,
        );
        check(
          isWholeWord(cmd.command, s.startByte, s.endByte),
          `${id}: ${fx.id} slice ${JSON.stringify(slice)} is not a whole word at ${s.startByte}-${s.endByte}`,
        );
      } else if (
        fx.targetKind === "file" ||
        fx.targetKind === "directory" ||
        fx.targetKind === "pattern"
      ) {
        check(
          typeof fx.target === "string" && pathSliceOk(slice, fx.target, fx.ruleId),
          `${id}: ${fx.id} slice ${JSON.stringify(slice)} does not anchor target ${JSON.stringify(fx.target)}`,
        );
      } else if (fx.kind === "UNKNOWN") {
        check(
          unknownSliceOk(fx.ruleId, slice, s, exp.effects),
          `${id}: ${fx.id} slice ${JSON.stringify(slice)} does not match rule ${fx.ruleId}`,
        );
      }
    }
    // unknowns[] entries must mirror UNKNOWN effect spans (PARSE_ERROR:
    // the single entry spans the whole command).
    if (exp.status === "PARSE_ERROR") {
      for (const un of exp.unknowns) {
        check(
          un.sourceSpan.startByte === 0 &&
            un.sourceSpan.endByte === Buffer.byteLength(cmd.command, "utf-8"),
          `${id}: PARSE_ERROR unknown entry must span the whole command`,
        );
      }
    } else {
      for (const un of exp.unknowns) {
        const s = un.sourceSpan;
        check(
          s.startRow === 0 &&
            s.endRow === 0 &&
            s.startColumn === s.startByte &&
            s.endColumn === s.endByte,
          `${id}: unknown entry ${un.reasonCode} span rows/columns must match byte offsets`,
        );
        check(
          exp.effects.some(
            (fx: any) =>
              fx.kind === "UNKNOWN" &&
              fx.sourceSpan.startByte === s.startByte &&
              fx.sourceSpan.endByte === s.endByte,
          ),
          `${id}: unknown entry ${un.reasonCode} span ${s.startByte}-${s.endByte} has no matching UNKNOWN effect`,
        );
      }
    }

    // Rule-family consistency (book §6.5), skipped for PARSE_ERROR.
    if (exp.status !== "PARSE_ERROR") {
      const rules = cmd.shell === "bash" ? BASH_RULES : PWSH_RULES;
      const heads = headsOf(cmd.command);
      const allowed = new Set<string>(["UNKNOWN"]);
      let unknownHead = false;
      for (const h of heads) {
        const kinds = rules[h];
        if (!kinds) {
          unknownHead = true;
        } else {
          for (const k of kinds) allowed.add(k);
        }
      }
      // Redirections add the corresponding effect kind.
      if (cmd.command.includes(">")) allowed.add("WRITE");
      if (cmd.command.includes("<")) allowed.add("READ");
      if (unknownHead) {
        check(
          hasUnknownEffect || exp.unknowns.length > 0,
          `${id}: unknown head command without UNKNOWN coverage`,
        );
      }
      for (const fx of exp.effects) {
        check(
          allowed.has(fx.kind),
          `${id}: effect kind ${fx.kind} is outside the §6.5 rule family for heads [${heads.join(", ")}]`,
        );
      }
    }
  }

  // Quota check.
  const b = [...commands.keys()].filter((id) => id.startsWith("SF-B-")).length;
  const p = [...commands.keys()].filter((id) => id.startsWith("SF-P-")).length;
  const u = [...commands.keys()].filter((id) => id.startsWith("SF-U-")).length;
  check(b === 20, `expected 20 Bash fixtures, got ${b}`);
  check(p === 20, `expected 20 PowerShell fixtures, got ${p}`);
  check(u === 20, `expected 20 unsupported fixtures, got ${u}`);

  console.log(
    `verify:oracle: ${checks} checks, ${failures.length} failures; ` +
      `60 fixtures (Bash ${b}, PowerShell ${p}, unsupported ${u}); ` +
      `statuses ${JSON.stringify(statusCount)}`,
  );
  if (failures.length > 0) {
    for (const f of failures) console.log(`FAIL: ${f}`);
    process.exit(1);
  }
  console.log("verify:oracle: PASS");
}

main();
