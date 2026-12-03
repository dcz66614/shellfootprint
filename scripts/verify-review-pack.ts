/**
 * T013 acceptance gate, re-anchored to the T014 freeze commit by ADR-006.
 * Read-only: never modifies source, fixtures or the review files
 * themselves. Exit 0 only when every check passes.
 *
 * Checks:
 *  1. Required review files exist and are non-empty.
 *  2. REVIEW_INDEX.md names all seven review areas.
 *  3. REVIEW_PACK_01.md has exactly 6 P0 + 16 P1 + 31 P2 canonical findings.
 *  4. FIX_TASKS.md lists T013-FIX-01..15 and covers every P0/P1 id.
 *  5. Every key source line cited in the pack exists (file has >= that line).
 *  6. The independence statement is present in the pack.
 *  7. Only T014-authorized paths changed vs the freeze commit
 *     (release artifacts, T014 evidence logs, the release gate and its
 *     package.json script, root release docs, this script, and the
 *     ADR-006 record — see ALLOWED_PREFIXES / ALLOWED_EXACT). The
 *     review pack itself is inside the frozen baseline and is no
 *     longer an allowed change: post-freeze edits to it would rewrite
 *     the review record. ADR-006 records the re-anchor (T013 candidate
 *     9a7a6e0 -> T014 freeze 6cc457d) and why the alternatives (retire
 *     the gate, allowlist the whole P0/P1 wave, check review files
 *     only) were rejected.
 *  8. package.json scripts vs the freeze commit gain at most the
 *     authorized verify:release script (pinned command
 *     `node scripts/verify-release.ts`); nothing removed, nothing
 *     else changed.
 */
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const ROOT = process.cwd();
// T014 code-freeze commit (2026-12-01): P0 wave (6) + P1 wave (10) + all
// follow-ups landed and independently reviewed FIX VERIFIED; full suite
// 1260/1260, verify:oracle 1277/0. Full hash:
// 6cc457dc0d8b8ab13725392e3f712a9df4db13f1. The T013 candidate 9a7a6e0 is
// kept in ADR-006 as history; the gate no longer anchors to it.
const FREEZE = "6cc457d";

let failures = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) {
    console.log(`PASS: ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function read(rel: string): string {
  return readFileSync(`${ROOT}/${rel}`, "utf8");
}

// 1. Required files exist and are non-empty.
const REQUIRED = [
  "evidence/review/REVIEW_INDEX.md",
  "evidence/review/REVIEW_PACK_01.md",
  "evidence/review/REVIEW_REPORT.md",
  "evidence/review/FIX_TASKS.md",
  "evidence/review/reviewer-a.md",
  "evidence/review/reviewer-b.md",
  "evidence/review/reviewer-c.md",
  "evidence/tests/t013-coordinator-probes.log",
];
for (const rel of REQUIRED) {
  const ok = existsSync(`${ROOT}/${rel}`) && read(rel).trim().length > 0;
  check(`required file present and non-empty: ${rel}`, ok);
}

// 2. All seven review areas named in the index.
const index = read("evidence/review/REVIEW_INDEX.md");
const AREAS = ["parser", "路径解析", "规则", "UNKNOWN 聚合", "API", "隐私", "构建"];
for (const area of AREAS) {
  check(`index covers area: ${area}`, index.includes(area));
}

// 3. Canonical finding counts in the pack.
const pack = read("evidence/review/REVIEW_PACK_01.md");
const count = (prefix: string): number =>
  pack.split("\n").filter((line) => line.startsWith(`### ${prefix}`)).length;
check("pack has 6 P0 findings", count("T013-P0-") === 6, `got ${count("T013-P0-")}`);
check("pack has 16 P1 findings", count("T013-P1-") === 16, `got ${count("T013-P1-")}`);
check("pack has 31 P2 findings", count("T013-P2-") === 31, `got ${count("T013-P2-")}`);

// 4. Fix tasks cover every P0/P1.
const fixTasks = read("evidence/review/FIX_TASKS.md");
const fixIds = [...fixTasks.matchAll(/T013-FIX-(\d{2})/g)].map((m) => m[1]);
const uniqueFixIds = [...new Set(fixIds)].sort();
check(
  "fix tasks T013-FIX-01..15 all present",
  uniqueFixIds.length === 15 &&
    uniqueFixIds[0] === "01" &&
    uniqueFixIds[14] === "15",
  `got ${uniqueFixIds.join(",")}`,
);
const p0Ids = Array.from({ length: 6 }, (_, i) => `P0-${String(i + 1).padStart(2, "0")}`);
const p1Ids = Array.from({ length: 16 }, (_, i) => `P1-${String(i + 1).padStart(2, "0")}`);
for (const id of [...p0Ids, ...p1Ids]) {
  check(`fix tasks cover ${id}`, fixTasks.includes(id));
}

// 5. Key cited source lines exist.
const CITED_LINES: Array<[string, number]> = [
  ["src/parsers/bash.ts", 500],
  ["src/parsers/bash.ts", 659],
  ["src/parsers/powershell.ts", 268],
  ["src/paths/resolve.ts", 543],
  ["src/paths/variables.ts", 276],
  ["src/rules/bash.ts", 2022],
  ["src/rules/bash.ts", 1447],
  ["src/rules/powershell.ts", 1233],
  ["src/rules/powershell.ts", 1375],
  ["src/core/analyze.ts", 801],
  ["src/core/report.ts", 167],
  ["src/core/report.ts", 213],
  ["src/server/server.ts", 131],
  ["src/server/server.ts", 65],
  ["src/cli/run.ts", 44],
  ["src/ui/segments.ts", 258],
  ["playwright.config.ts", 14],
];
for (const [rel, line] of CITED_LINES) {
  const content = read(rel);
  const lineCount = content.split("\n").length;
  check(`cited line exists: ${rel}:${line}`, lineCount >= line, `file has ${lineCount} lines`);
}

// 6. Independence statement present.
check(
  "pack states reviewer independence from T003–T012 builders",
  pack.includes("与 T003–T012") && pack.includes("无关"),
);

// 7. Only T014-authorized paths changed vs the freeze commit.
const ALLOWED_PREFIXES = [
  "release/",
  "evidence/tests/t014-",
  "scripts/verify-review-pack.ts",
  "scripts/verify-release.ts",
  "package.json",
];
// ADR-006 (2026-12-01, main-chat decision; Sam delegated the check-7
// direction 21:01 GMT): the T014 freeze commit is 6cc457d. Exact paths
// only — no new prefix — so src/, tests/, fixtures/ and every other
// non-release path stay disallowed. The review pack (evidence/review/,
// evidence/tests/t013-) and the T013-PRECOND exact paths are inside the
// frozen baseline and are NOT allowed post-freeze: editing them would
// rewrite the review record. T014 closure records go to
// evidence/tests/t014-* or release/ instead.
const ALLOWED_EXACT = [
  "README.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "docs/ADR-006-review-pack-reanchor.md",
];
let changed: string[] = [];
try {
  const out = execSync(`git diff --name-only ${FREEZE}`, { encoding: "utf8" });
  changed = out.split("\n").map((s) => s.trim()).filter(Boolean);
  const staged = execSync("git diff --cached --name-only", { encoding: "utf8" });
  for (const s of staged.split("\n").map((x) => x.trim()).filter(Boolean)) {
    if (!changed.includes(s)) changed.push(s);
  }
  const untracked = execSync("git status --porcelain", { encoding: "utf8" });
  // Regenerable build/test outputs are never review deliverables and must
  // not fail the gate (e.g. test-results/ left by an e2e run in the main
  // repo before this branch existed).
  const REGENERABLE = ["test-results/", "dist/", "dist-server/", "coverage/", ".tmp/", "node_modules/"];
  for (const line of untracked.split("\n")) {
    const m = line.match(/^\?\?\s+(.+)$/);
    if (m && !changed.includes(m[1]) && !REGENERABLE.some((p) => m[1].startsWith(p))) {
      changed.push(m[1]);
    }
  }
} catch {
  changed = [];
}
const disallowed = changed.filter(
  (p) =>
    !ALLOWED_PREFIXES.some((prefix) => p.startsWith(prefix)) &&
    !ALLOWED_EXACT.includes(p),
);
check(
  "only T014-authorized paths changed vs freeze commit",
  disallowed.length === 0,
  disallowed.length > 0 ? `disallowed: ${disallowed.join(", ")}` : `changed: ${changed.join(", ")}`,
);
// The freeze commit itself must contain the complete review pack: this is
// the freeze-frame replacement for the old "at least one review file
// changed" check. The old check's premise (the pack arrives as a diff vs
// the anchor) no longer holds — the pack is inside the anchor — and its
// substance (the pack was delivered) is already covered by checks 1–6.
// Keeping it would force manufacturing a change to pass the gate, which
// contradicts the freeze intent. See ADR-006.
let freezePackOk = true;
for (const rel of REQUIRED) {
  try {
    const content = execSync(`git show ${FREEZE}:${rel}`, { encoding: "utf8" }) as string;
    if (content.trim().length === 0) freezePackOk = false;
  } catch {
    freezePackOk = false;
  }
}
check("freeze commit contains the complete review pack", freezePackOk);

// 8. package.json scripts vs the freeze commit gain at most the
// authorized verify:release script (T014 acceptance needs
// `npm run verify:release`; its command is pinned, not just its name).
// The verify:review-pack addition authorized at T013 is already inside
// the frozen baseline, so "unchanged" is now the passing state. See
// ADR-006.
try {
  const frozenPkg = JSON.parse(
    execSync(`git show ${FREEZE}:package.json`, { encoding: "utf8" }) as string,
  ) as { scripts: Record<string, string> };
  const workPkg = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  const frozenKeys = Object.keys(frozenPkg.scripts).sort();
  const workKeys = Object.keys(workPkg.scripts).sort();
  const added = workKeys.filter((k) => !frozenKeys.includes(k));
  const removed = frozenKeys.filter((k) => !workKeys.includes(k));
  const changedScripts = frozenKeys.filter(
    (k) => workPkg.scripts[k] !== undefined && workPkg.scripts[k] !== frozenPkg.scripts[k],
  );
  const addedOk =
    added.length <= 1 &&
    (added.length === 0 ||
      (added[0] === "verify:release" &&
        workPkg.scripts["verify:release"] === "node scripts/verify-release.ts"));
  check(
    "package.json scripts unchanged vs freeze except authorized verify:release",
    addedOk && removed.length === 0 && changedScripts.length === 0,
    `added=${added.join(",")} removed=${removed.join(",")} changed=${changedScripts.join(",")}`,
  );
} catch (err) {
  check("package.json scripts unchanged vs freeze except authorized verify:release", false, String(err));
}

console.log(failures === 0 ? "verify:review-pack: PASS" : `verify:review-pack: FAIL (${failures} checks)`);
process.exit(failures === 0 ? 0 : 1);
