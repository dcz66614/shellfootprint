/**
 * T014 release gate: verify the release artifacts are complete and
 * internally consistent with the packaged commit. Read-only: never
 * modifies source, fixtures or the release files themselves. Exit 0
 * only when every check passes.
 *
 * Checks:
 *  1. release/source.zip exists and is non-empty.
 *  2. `sha256sum -c release/SHA256SUMS.txt` passes from the repo root.
 *  3. The manifest names a real commit that is an ancestor of HEAD.
 *  4. The manifest's freeze commit is 6cc457d (ADR-006).
 *  5. The manifest's recorded zip hash / size / file count match the
 *     actual release/source.zip.
 *  6. The zip's file list equals exactly the packaged commit's tracked
 *     files (no release/ entries, nothing missing, nothing extra).
 *  7. Every gate the manifest records as pass has its T014 log on disk
 *     with the expected pass marker and a trailing EXIT=0 line.
 *  8. README.md / LICENSE / THIRD_PARTY_NOTICES.md exist and are
 *     non-empty; the README carries the standing §5.3 disclaimer.
 *  9. The four release screenshots exist and match the manifest hashes.
 * 10. The manifest version matches package.json.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const ROOT = process.cwd();
const FREEZE_FULL = "6cc457dc0d8b8ab13725392e3f712a9df4db13f1";
const DISCLAIMER = "静态分析；命令尚未执行；不构成安全保证。";

let failures = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (ok) {
    console.log(`PASS: ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function sha256File(rel: string): string {
  return createHash("sha256").update(readFileSync(`${ROOT}/${rel}`)).digest("hex");
}

function run(cmd: string): string {
  return execSync(cmd, { encoding: "utf8", cwd: ROOT }) as string;
}

// 1. source.zip exists and is non-empty.
const zipRel = "release/source.zip";
const zipOk = existsSync(`${ROOT}/${zipRel}`) && statSync(`${ROOT}/${zipRel}`).size > 0;
check("release/source.zip exists and is non-empty", zipOk);

// 2. SHA256SUMS.txt verifies.
let sumsOk = false;
try {
  run("sha256sum -c release/SHA256SUMS.txt");
  sumsOk = true;
} catch {
  sumsOk = false;
}
check("sha256sum -c release/SHA256SUMS.txt passes", sumsOk);

// 3–10 need the manifest.
let manifest: Record<string, any> | null = null;
try {
  manifest = JSON.parse(readFileSync(`${ROOT}/release/RELEASE_MANIFEST.json`, "utf8")) as Record<
    string,
    any
  >;
} catch (err) {
  manifest = null;
}
check("release/RELEASE_MANIFEST.json parses", manifest !== null);

if (manifest !== null) {
  // 3. Manifest commit is real and an ancestor of HEAD.
  const commit = String(manifest.commit ?? "");
  let commitOk = /^[0-9a-f]{40}$/.test(commit);
  if (commitOk) {
    try {
      run(`git cat-file -e ${commit}^{commit}`);
      run(`git merge-base --is-ancestor ${commit} HEAD`);
    } catch {
      commitOk = false;
    }
  }
  check("manifest commit is a real commit and an ancestor of HEAD", commitOk, `commit=${commit}`);

  // 4. Freeze commit is ADR-006's 6cc457d.
  check("manifest freeze commit is 6cc457d", manifest.freezeCommit === FREEZE_FULL);

  // 5. Recorded zip hash / size / file count match the actual zip.
  const zipBytes = zipOk ? statSync(`${ROOT}/${zipRel}`).size : -1;
  let zipEntries: string[] = [];
  try {
    zipEntries = run(`unzip -Z1 ${zipRel}`)
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.endsWith("/"));
  } catch {
    zipEntries = [];
  }
  check("manifest sourceZipSha256 matches release/source.zip", manifest.sourceZipSha256 === sha256File(zipRel));
  check("manifest sourceZipBytes matches release/source.zip", manifest.sourceZipBytes === zipBytes, `got ${zipBytes}`);
  check("manifest sourceZipFiles matches zip entry count", manifest.sourceZipFiles === zipEntries.length, `got ${zipEntries.length}`);

  // 6. Zip file list equals the packaged commit's tracked files exactly.
  let tracked: string[] = [];
  try {
    tracked = run(`git ls-tree -r --name-only ${commit}`)
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    tracked = [];
  }
  const zipSorted = [...zipEntries].sort();
  const trackedSorted = [...tracked].sort();
  const listOk =
    zipSorted.length === trackedSorted.length &&
    zipSorted.every((v, i) => v === trackedSorted[i]);
  const missing = trackedSorted.filter((f) => !zipSorted.includes(f));
  const extra = zipSorted.filter((f) => !trackedSorted.includes(f));
  check(
    "zip file list equals packaged commit tracked files",
    listOk,
    `missing=${missing.slice(0, 5).join(",")} extra=${extra.slice(0, 5).join(",")}`,
  );

  // 7. Every recorded gate has its T014 log with the pass marker + EXIT=0.
  const gates = (manifest.gates ?? {}) as Record<string, Record<string, unknown>>;
  const GATE_LOG_CHECKS: Array<[string, string, string]> = [
    ["typecheck", "evidence/tests/t014-typecheck.log", "EXIT=0"],
    ["fullSuite", "evidence/tests/t014-test-full.log", "1260 passed"],
    ["fixtures", "evidence/tests/t014-test-fixtures.log", "72 passed"],
    ["e2e", "evidence/tests/t014-test-e2e.log", "7 passed"],
    ["privacy", "evidence/tests/t014-verify-privacy.log", "verify:privacy: PASS"],
    ["oracle", "evidence/tests/t014-verify-oracle.log", "1277 checks, 0 failures"],
    ["reviewPack", "evidence/tests/t014-verify-review-pack.log", "verify:review-pack: PASS"],
    ["build", "evidence/tests/t014-build.log", "built in"],
  ];
  for (const [gate, logRel, marker] of GATE_LOG_CHECKS) {
    const g = gates[gate];
    let ok = g !== undefined && g.result === "pass" && existsSync(`${ROOT}/${logRel}`);
    if (ok) {
      const content = readFileSync(`${ROOT}/${logRel}`, "utf8");
      ok = content.includes(marker) && content.trimEnd().endsWith("EXIT=0");
    }
    check(`gate ${gate} pass recorded and backed by log ${logRel}`, ok);
  }
  check("manifest fullSuite tests is 1260", gates.fullSuite?.tests === 1260);
  check("manifest fixtures tests is 72", gates.fixtures?.tests === 72);
  check("manifest e2e tests is 7", gates.e2e?.tests === 7);
  check(
    "manifest oracle is 1277 checks 0 failures",
    gates.oracle?.checks === 1277 && gates.oracle?.failures === 0,
  );
  check(
    "manifest reviewPack is 62/62",
    gates.reviewPack?.passed === 62 && gates.reviewPack?.total === 62,
  );

  // 8. Root release docs exist and carry the required content.
  for (const rel of ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    check(
      `release doc present and non-empty: ${rel}`,
      existsSync(`${ROOT}/${rel}`) && readFileSync(`${ROOT}/${rel}`, "utf8").trim().length > 0,
    );
  }
  check(
    "README carries the standing §5.3 disclaimer",
    existsSync(`${ROOT}/README.md`) && readFileSync(`${ROOT}/README.md`, "utf8").includes(DISCLAIMER),
  );
  check(
    "LICENSE is the MIT license",
    existsSync(`${ROOT}/LICENSE`) && readFileSync(`${ROOT}/LICENSE`, "utf8").startsWith("MIT License"),
  );

  // 9. Screenshots exist and match the manifest hashes.
  const shots = (manifest.screenshots ?? []) as Array<{ file: string; sha256: string }>;
  check("manifest lists 4 screenshots", shots.length === 4);
  for (const shot of shots) {
    const rel = `release/screenshots/${shot.file}`;
    const ok =
      existsSync(`${ROOT}/${rel}`) &&
      statSync(`${ROOT}/${rel}`).size > 0 &&
      sha256File(rel) === shot.sha256;
    check(`screenshot matches manifest hash: ${shot.file}`, ok);
  }

  // 10. Manifest version matches package.json.
  try {
    const pkg = JSON.parse(readFileSync(`${ROOT}/package.json`, "utf8")) as { version: string };
    check("manifest version matches package.json", manifest.version === pkg.version, `manifest=${manifest.version} pkg=${pkg.version}`);
  } catch (err) {
    check("manifest version matches package.json", false, String(err));
  }
}

console.log(failures === 0 ? "verify:release: PASS" : `verify:release: FAIL (${failures} checks)`);
process.exit(failures === 0 ? 0 : 1);
