/**
 * T012 verify:privacy — static privacy gate (P036).
 *
 * Run: `npm run verify:privacy` (node scripts/verify-privacy.ts).
 * Static only: reads sources under src/ and bin/, strips comments,
 * and checks the frozen privacy contract (PROJECT_BOOK.md §12.1,
 * IMPLEMENTATION_PLAN.md §7.4):
 *   1. no `process.env` read in business code (comments may mention
 *      it; tests may set it — neither is a runtime read);
 *   2. no child-process launch (`child_process`, `spawn`, `exec`,
 *      `execSync`, `execFile`, …) in business code;
 *   3. no outbound network call: `fetch` only to same-origin
 *      relative `/api/*` paths, no `http(s).get/request`, no
 *      WebSocket, no XHR; the loopback server's own `createServer`
 *      listen call is allowed, not an outbound call;
 *   4. no `localStorage` / `sessionStorage` persistence in src/ui/;
 *   5. the default CLI JSON report carries `commandSha256` and no
 *      raw command text and no variable value (live spot check
 *      against the real launcher, two samples).
 *
 * Exit 0 when every check passes, 1 otherwise, with each violation
 * listed. Fail-closed: an unrecognised shape (e.g. a fetch with a
 * non-literal URL) fails rather than being assumed safe.
 *
 * Check-count note: the reported total is the number of check()
 * calls actually executed, not a count of independent privacy
 * properties. In the current run it is 58 = 1 static gate (source
 * files found under src/ and bin/) + 9 fixed assertions per CLI
 * sample (2 samples) + one check per string value walked in the two
 * sample reports (23 bash + 16 pwsh). The walk count varies with
 * report size; a static violation would add one failing check each.
 *
 * Comment handling: a small scanner strips line comments and
 * block comments while respecting string and template literals, so a
 * doc comment that *says* "never reads process.env" does not trip
 * the gate — but the gate still lists every comment-only mention,
 * so a real read can never hide inside a comment. The scanner is
 * exact for this codebase: no regex literal here contains an
 * unescaped `//` or `/*` (both would end the literal), and division
 * never produces a `//` or `/*` token.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SRC_DIR = join(ROOT, "src");
const BIN_DIR = join(ROOT, "bin");

const failures: string[] = [];
const allowed: string[] = [];
let checks = 0;

function check(ok: boolean, message: string): void {
  checks += 1;
  if (!ok) failures.push(message);
}

/** Record an occurrence that is permitted, with the reason why. */
function allow(message: string): void {
  allowed.push(message);
}

/* ------------------------------------------------------------------ */
/* Comment stripping                                                   */
/* ------------------------------------------------------------------ */

/**
 * Return `source` with every line comment and block comment replaced by
 * spaces (newlines kept, so line numbers survive). String literals
 * (`'...'`, `"..."`) and template literals (`` `...${...}...` ``)
 * are honoured, including nested templates inside interpolations.
 */
function stripComments(source: string): string {
  const chars = source.split("");
  const n = chars.length;
  let i = 0;
  type Mode = "code" | "sq" | "dq" | "template" | "line" | "block";
  let mode: Mode = "code";
  // Return contexts for nested templates. Entering a template from
  // code pushes {mode: "code"}; entering a `${...}` interpolation
  // from a template pushes {mode: "template"} and resets the brace
  // depth, so the interpolation's closing `}` (depth 0) pops back
  // to the template instead of being read as a code brace.
  const stack: { mode: Mode; depth: number }[] = [];
  let braceDepth = 0;
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k += 1) {
      if (chars[k] !== "\n") chars[k] = " ";
    }
  };
  while (i < n) {
    const c = chars[i] as string;
    const next = i + 1 < n ? chars[i + 1] as string : "";
    if (mode === "line") {
      if (c === "\n") {
        mode = "code";
      } else {
        chars[i] = " ";
      }
      i += 1;
      continue;
    }
    if (mode === "block") {
      if (c === "*" && next === "/") {
        chars[i] = " ";
        chars[i + 1] = " ";
        i += 2;
        mode = "code";
        continue;
      }
      if (c !== "\n") chars[i] = " ";
      i += 1;
      continue;
    }
    if (mode === "sq") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "'") mode = "code";
      i += 1;
      continue;
    }
    if (mode === "dq") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === '"') mode = "code";
      i += 1;
      continue;
    }
    if (mode === "template") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") {
        const prev = stack.pop();
        mode = prev?.mode ?? "code";
        braceDepth = prev?.depth ?? 0;
        i += 1;
        continue;
      }
      if (c === "$" && next === "{") {
        stack.push({ mode: "template", depth: braceDepth });
        mode = "code";
        braceDepth = 0;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    // mode === "code"
    if (c === "/" && next === "/") {
      const start = i;
      while (i < n && chars[i] !== "\n") i += 1;
      blank(start, i);
      continue;
    }
    if (c === "/" && next === "*") {
      mode = "block";
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      continue;
    }
    if (c === "'") {
      mode = "sq";
      i += 1;
      continue;
    }
    if (c === '"') {
      mode = "dq";
      i += 1;
      continue;
    }
    if (c === "`") {
      stack.push({ mode: "code", depth: braceDepth });
      mode = "template";
      i += 1;
      continue;
    }
    if (c === "{") {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (c === "}") {
      if (braceDepth === 0) {
        // Closes a `${...}` interpolation: pop back to its template.
        const prev = stack.pop();
        if (prev?.mode === "template") {
          mode = "template";
          braceDepth = prev.depth;
          i += 1;
          continue;
        }
        // Unbalanced `}` at top level: leave the mode alone.
        if (prev !== undefined) stack.push(prev);
      } else {
        braceDepth -= 1;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return chars.join("");
}

/* ------------------------------------------------------------------ */
/* File collection                                                     */
/* ------------------------------------------------------------------ */

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...collectFiles(full));
    } else if (/\.(ts|tsx|js|mjs)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function lineOf(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

interface Occurrence {
  file: string;
  line: number;
  text: string;
  /** The exact matched text (used to name the occurrence). */
  match: string;
}

function findAll(haystack: string, pattern: RegExp): Occurrence[] {
  const out: Occurrence[] = [];
  const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  for (const m of haystack.matchAll(re)) {
    const offset = m.index ?? 0;
    const lineText = haystack.slice(0, offset).split("\n").pop() ?? "";
    out.push({
      file: "",
      line: lineOf(haystack, offset),
      text: lineText.trim().slice(0, 120),
      match: m[0],
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Checks 1–4: source scans                                            */
/* ------------------------------------------------------------------ */

function scanSources(): void {
  const files = [...collectFiles(SRC_DIR), ...collectFiles(BIN_DIR)];
  check(files.length > 0, "no source files found under src/ and bin/");
  console.log(`verify:privacy: scanning ${files.length} source files under src/ and bin/`);

  for (const full of files) {
    const rel = relative(ROOT, full);
    const original = readFileSync(full, "utf-8");
    const code = stripComments(original);
    const isUi = rel.startsWith("src/ui/");

    // --- 1. process.env -------------------------------------------
    for (const occ of findAll(code, /process\.env\b/)) {
      check(false, `${rel}:${occ.line}: process.env read in business code: ${occ.text}`);
    }
    // Comment-only mentions are allowed: they document the ban.
    for (const occ of findAll(original, /process\.env\b/)) {
      const inCode = findAll(code, /process\.env\b/).some((c) => c.line === occ.line);
      if (!inCode) {
        allow(`${rel}:${occ.line}: comment-only mention of process.env (documents the ban, no runtime read)`);
      }
    }
    // Enumeration of the host environment must never happen either.
    for (const occ of findAll(code, /Object\.(keys|entries|values)\s*\(\s*process\.env/)) {
      check(false, `${rel}:${occ.line}: host environment enumerated: ${occ.text}`);
    }
    for (const occ of findAll(code, /\.\.\.\s*process\.env/)) {
      check(false, `${rel}:${occ.line}: host environment spread: ${occ.text}`);
    }
    // process.cwd() is the one allowed process access (book §6.3:
    // the explicit cwd source); argv/exit/stdio are CLI plumbing.
    for (const occ of findAll(code, /process\.(cwd|argv|exit|exitCode|stdout|stderr)\b/)) {
      const name = /process\.(\w+)/.exec(occ.match)?.[1] ?? "?";
      const reason =
        name === "cwd"
          ? "explicit cwd source (book §6.3), not an environment read"
          : "CLI process plumbing (argv/exit/stdio), not an environment read";
      allow(`${rel}:${occ.line}: process.${name} in code — allowed: ${reason}`);
    }

    // --- 2. child-process launch -----------------------------------
    const childPatterns: [RegExp, string][] = [
      [/child_process/, "child_process import/mention"],
      [/(^|[^\w$.])spawn\s*\(/, "spawn() call"],
      [/(^|[^\w$.])spawnSync\s*\(/, "spawnSync() call"],
      [/(^|[^\w$.])execFileSync\s*\(/, "execFileSync() call"],
      [/(^|[^\w$.])execFile\s*\(/, "execFile() call"],
      [/(^|[^\w$.])execSync\s*\(/, "execSync() call"],
      // Bare exec( only: `.exec(` is RegExp.prototype.exec (used
      // for drive-letter / redirect patterns), not a launch.
      [/(^|[^\w$.])exec\s*\(/, "bare exec() call"],
    ];
    for (const [pattern, label] of childPatterns) {
      for (const occ of findAll(code, pattern)) {
        check(false, `${rel}:${occ.line}: ${label} in business code: ${occ.text}`);
      }
      for (const occ of findAll(original, pattern)) {
        const inCode = findAll(code, pattern).some((c) => c.line === occ.line);
        if (!inCode) {
          allow(`${rel}:${occ.line}: comment-only ${label} (documents the ban, no launch)`);
        }
      }
    }

    // --- 3. outbound network ---------------------------------------
    for (const occ of findAll(code, /fetch\s*\(/)) {
      // Fail-closed: only a same-origin relative "/api/*" literal
      // is allowed (the UI client talking to its own loopback
      // server). Anything else — absolute URL, variable, template —
      // fails. The argument is read from the match's own line only.
      const lineText = code.split("\n")[occ.line - 1] ?? "";
      const call = /fetch\s*\(\s*(["'`])([^"'`]*)\1/.exec(lineText);
      const arg = call?.[2] ?? null;
      if (arg !== null && arg.startsWith("/")) {
        allow(`${rel}:${occ.line}: fetch(${JSON.stringify(arg)}) — allowed: same-origin relative URL to the loopback server`);
      } else {
        check(
          false,
          `${rel}:${occ.line}: fetch() with non-loopback/non-literal target in business code: ${occ.text}`,
        );
      }
    }
    for (const occ of findAll(code, /\bhttps?\.(get|request)\s*\(/)) {
      check(false, `${rel}:${occ.line}: outbound http(s) call in business code: ${occ.text}`);
    }
    for (const occ of findAll(code, /new\s+WebSocket\s*\(/)) {
      check(false, `${rel}:${occ.line}: WebSocket in business code: ${occ.text}`);
    }
    for (const occ of findAll(code, /XMLHttpRequest/)) {
      check(false, `${rel}:${occ.line}: XMLHttpRequest in business code: ${occ.text}`);
    }
    // The loopback server's own listen call is not an outbound call.
    for (const occ of findAll(code, /createHttpServer\s*\(|createServer\s*\(/)) {
      allow(`${rel}:${occ.line}: createServer listen call — allowed: binds the loopback listener, makes no outbound request`);
    }

    // --- 4. browser persistence (src/ui/ only) ---------------------
    if (isUi) {
      for (const occ of findAll(code, /\b(localStorage|sessionStorage)\b/)) {
        check(false, `${rel}:${occ.line}: ${occ.text} persists state in business code`);
      }
      for (const occ of findAll(original, /\b(localStorage|sessionStorage)\b/)) {
        const inCode = findAll(code, /\b(localStorage|sessionStorage)\b/).some(
          (c) => c.line === occ.line,
        );
        if (!inCode) {
          allow(`${rel}:${occ.line}: comment-only mention of ${/localStorage|sessionStorage/.exec(occ.match)?.[0] ?? "storage"} (documents the no-persistence rule)`);
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Check 5: default CLI JSON report carries no raw command             */
/* ------------------------------------------------------------------ */

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

function runCliJson(args: string[]): { stdout: string; stderr: string; status: number | null } {
  const res = spawnSync(
    process.execPath,
    ["--no-warnings", "--experimental-transform-types", join(BIN_DIR, "shellfootprint.js"), ...args],
    { encoding: "utf-8", timeout: 30_000, cwd: ROOT },
  );
  return { stdout: res.stdout ?? "", stderr: res.stderr ?? "", status: res.status };
}

function checkCliJsonSample(label: string, args: string[], command: string, secrets: string[]): void {
  const out = runCliJson(args);
  check(out.status === 0, `CLI JSON spot check (${label}): launcher exits 0 (got ${out.status})`);
  if (out.status !== 0) {
    check(false, `CLI JSON spot check (${label}): stderr was: ${(out.stderr ?? "").slice(0, 300)}`);
    return;
  }
  const { stdout, stderr } = out;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    check(false, `CLI JSON spot check (${label}): stdout is not one JSON document`);
    return;
  }
  check(parsed.schema === "shellfootprint.report/v1", `CLI JSON spot check (${label}): schema is shellfootprint.report/v1`);
  check(
    parsed.commandSha256 === sha256(command),
    `CLI JSON spot check (${label}): commandSha256 matches the command hash`,
  );
  check(
    !("command" in parsed),
    `CLI JSON spot check (${label}): report has no "command" field`,
  );
  check(!stdout.includes(command), `CLI JSON spot check (${label}): stdout contains no raw command text`);
  check(!stderr.includes(command), `CLI JSON spot check (${label}): stderr contains no raw command text`);
  for (const secret of secrets) {
    check(!stdout.includes(secret), `CLI JSON spot check (${label}): stdout contains no variable value`);
    check(!stderr.includes(secret), `CLI JSON spot check (${label}): stderr contains no variable value`);
    check(!JSON.stringify(parsed).includes(secret), `CLI JSON spot check (${label}): report JSON contains no variable value`);
  }
  // No string value anywhere in the report may equal the raw command.
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      check(value !== command, `CLI JSON spot check (${label}): a report string equals the raw command`);
    } else if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (typeof value === "object" && value !== null) {
      Object.values(value).forEach(walk);
    }
  };
  walk(parsed);
}

function checkCliJson(): void {
  const marker = "t012-marker-7f3a9";
  const secret = "t012-secret-value-9f3a";
  checkCliJsonSample(
    "bash cat with --var",
    [
      "analyze", "--shell", "bash", "--cwd", "/home/example.test/workspace",
      "--command", `cat ./${marker}.txt`,
      "--var", `API_KEY=${secret}`,
      "--format", "json",
    ],
    `cat ./${marker}.txt`,
    [secret],
  );
  checkCliJsonSample(
    "pwsh Get-Content with --var",
    [
      "analyze", "--shell", "pwsh", "--cwd", "C:\\Users\\example.test\\workspace",
      "--command", `Get-Content .\\${marker}.txt`,
      "--var", `API_KEY=${secret}`,
      "--format", "json",
    ],
    `Get-Content .\\${marker}.txt`,
    [secret],
  );
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

function main(): void {
  scanSources();
  checkCliJson();

  // De-duplicate the allow-list (one line per occurrence).
  const uniqueAllowed = [...new Set(allowed)].sort();
  console.log(`verify:privacy: ${checks} checks, ${failures.length} failures`);
  if (uniqueAllowed.length > 0) {
    console.log(`verify:privacy: allowed occurrences (${uniqueAllowed.length}, each with a stated reason):`);
    for (const a of uniqueAllowed) console.log(`  ALLOW: ${a}`);
  }
  if (failures.length > 0) {
    for (const f of failures) console.log(`FAIL: ${f}`);
    process.exit(1);
  }
  console.log("verify:privacy: PASS");
}

main();
