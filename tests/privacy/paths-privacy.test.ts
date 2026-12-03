/**
 * T005 — privacy tests for the path resolver.
 * Proves, behaviourally and at source level, that path resolution:
 * - never reads the host environment (a variable that exists in the
 *   process environment but not in the snapshot still resolves UNKNOWN,
 *   and a snapshot value wins over the host value);
 * - never touches the filesystem (lexical resolution of paths under
 *   directories that do not exist still succeeds; no filesystem,
 *   child-process or network call appears in the resolver sources);
 * - never leaks a variable value into a message or a report-safe
 *   description.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCwdState, resolvePath } from "../../src/paths/resolve";
import {
  createVariableSnapshot,
  describeVariableUsage,
  expandVariables,
} from "../../src/paths/variables";

const POSIX_CWD = "/home/example.test/workspace";
const SRC_DIR = join(__dirname, "..", "..", "src", "paths");

function readSource(file: string): string {
  return readFileSync(join(SRC_DIR, file), "utf8");
}

describe("host environment is never read", () => {
  it("a variable present in the process environment but absent from the snapshot is UNKNOWN", () => {
    process.env.T005_HOST_ONLY_VAR = "/host/secret/dir";
    process.env.HOME = "/host/home-should-not-be-used";
    try {
      const out = resolvePath("$T005_HOST_ONLY_VAR/file.txt", {
        cwd: createCwdState(POSIX_CWD, "posix"),
        platform: "posix",
        shell: "bash",
        variables: {},
      });
      expect(out).toMatchObject({
        status: "unknown",
        reasonCode: "UNRESOLVED_VARIABLE",
        unresolvedNames: ["T005_HOST_ONLY_VAR"],
      });
      const home = resolvePath("$HOME/.config/app.conf", {
        cwd: createCwdState(POSIX_CWD, "posix"),
        platform: "posix",
        shell: "bash",
        variables: {},
      });
      expect(home).toMatchObject({
        status: "unknown",
        reasonCode: "UNRESOLVED_VARIABLE",
        unresolvedNames: ["HOME"],
      });
      if (home.status === "unknown") {
        expect(home.message).not.toContain("/host/home-should-not-be-used");
      }
    } finally {
      delete process.env.T005_HOST_ONLY_VAR;
      delete process.env.HOME;
    }
  });

  it("a snapshot value wins over the host value and the host value is never used", () => {
    process.env.T005_SNAPSHOT_VAR = "/host/value";
    try {
      const out = resolvePath("$T005_SNAPSHOT_VAR/file.txt", {
        cwd: createCwdState(POSIX_CWD, "posix"),
        platform: "posix",
        shell: "bash",
        variables: { T005_SNAPSHOT_VAR: "snapdir" },
      });
      expect(out).toMatchObject({
        status: "resolved",
        absolute: "/home/example.test/workspace/snapdir/file.txt",
      });
    } finally {
      delete process.env.T005_SNAPSHOT_VAR;
    }
  });

  it("PowerShell $env: names absent from the snapshot stay UNKNOWN even if set on the host", () => {
    process.env.USERPROFILE = "C:\\Host\\User";
    try {
      const out = resolvePath("$env:USERPROFILE\\Downloads\\old.zip", {
        cwd: createCwdState("C:\\Users\\example.test\\workspace", "windows"),
        platform: "windows",
        shell: "pwsh",
      });
      expect(out).toMatchObject({
        status: "unknown",
        reasonCode: "UNRESOLVED_VARIABLE",
        unresolvedNames: ["env:USERPROFILE"],
      });
      if (out.status === "unknown") {
        expect(out.message).not.toContain("C:\\Host\\User");
      }
    } finally {
      delete process.env.USERPROFILE;
    }
  });
});

describe("no filesystem access", () => {
  it("resolves paths under directories that do not exist, lexically", () => {
    const out = resolvePath("./no-such-dir-xyz-12345/nested/file.txt", {
      cwd: createCwdState(POSIX_CWD, "posix"),
      platform: "posix",
      shell: "bash",
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/no-such-dir-xyz-12345/nested/file.txt",
    });
  });

  it("does not follow a symlink-like component: .. is purely lexical", () => {
    const out = resolvePath("./link/../file.txt", {
      cwd: createCwdState(POSIX_CWD, "posix"),
      platform: "posix",
      shell: "bash",
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/file.txt",
    });
  });

  it("resolver sources contain no filesystem, child-process or network calls", () => {
    for (const file of ["resolve.ts", "variables.ts"]) {
      const src = readSource(file);
      expect(src).not.toMatch(/\bprocess\.env\b/);
      expect(src).not.toMatch(/\bprocess\.cwd\s*\(/);
      expect(src).not.toMatch(/node:fs/);
      expect(src).not.toMatch(/from\s+["']fs["']/);
      expect(src).not.toMatch(/\bfs\.(stat|exists|read|readdir|realpath)/);
      expect(src).not.toMatch(/\b(statSync|existsSync|readFileSync|readdirSync|realpathSync)\b/);
      expect(src).not.toMatch(/\brealpath\b/);
      expect(src).not.toMatch(/child_process/);
      // Bare child-process calls only: `.exec(` is RegExp.prototype.exec
      // (used for the drive-letter pattern), not a process launch.
      expect(src).not.toMatch(/(^|[^\w.])(exec|execSync|spawn|spawnSync|execFile)\s*\(/m);
      expect(src).not.toMatch(/\bfetch\s*\(/);
      expect(src).not.toMatch(/\bhttps?\.(get|request)\b/);
    }
  });
});

describe("variable values never leak", () => {
  it("unresolved expansion names the missing variable but never carries a snapshot value", () => {
    const secret = "t005-secret-value-xyz";
    const out = expandVariables(
      "$MISSING/x",
      createVariableSnapshot({ OTHER: secret }),
      "bash",
    );
    expect(out.status).toBe("unresolved");
    expect(JSON.stringify(out)).not.toContain(secret);
  });

  it("unknown path messages contain no snapshot values", () => {
    const secret = "t005-secret-value-xyz";
    const out = resolvePath("$MISSING/file.txt", {
      cwd: createCwdState(POSIX_CWD, "posix"),
      platform: "posix",
      shell: "bash",
      variables: { OTHER: secret },
    });
    expect(out.status).toBe("unknown");
    if (out.status === "unknown") {
      expect(out.message).toContain("MISSING");
      expect(out.message).not.toContain(secret);
      expect(JSON.stringify(out)).not.toContain(secret);
    }
  });

  it("report-safe variable descriptions contain no value", () => {
    const span = {
      startByte: 0,
      endByte: 5,
      startRow: 0,
      startColumn: 0,
      endRow: 0,
      endColumn: 5,
    };
    const usage = describeVariableUsage("SOME_VAR", true, span);
    expect(JSON.stringify(usage)).not.toContain("t005-secret-value-xyz");
    expect(Object.keys(usage).sort()).toEqual(["name", "resolved", "sourceSpan"]);
  });
});
