/**
 * T005 — lexical path resolution tests (POSIX + Windows flavours).
 * Covers: absolute/relative paths, `.`/`..` normalisation, `..` escape
 * past the workspace root, drive/UNC/rooted Windows paths, glob
 * patterns kept as patterns, unknown variables, unknown cwd, and the
 * frozen-oracle shapes SF-B-04, SF-U-07/08/17/19/20.
 */
import { describe, expect, it } from "vitest";
import {
  createCwdState,
  isAbsolutePath,
  isBareUncPath,
  isGlobPattern,
  isInsideWorkspace,
  normalizeLexicalPath,
  relativePath,
  resolvePath,
  type ResolveOptions,
} from "../../src/paths/resolve";

const POSIX_CWD = "/home/example.test/workspace";
const WIN_CWD = "C:\\Users\\example.test\\workspace";

function posixOpts(cwd = POSIX_CWD, variables?: Record<string, string>): ResolveOptions {
  return { cwd: createCwdState(cwd, "posix"), platform: "posix", shell: "bash", variables };
}

function winOpts(cwd = WIN_CWD, variables?: Record<string, string>): ResolveOptions {
  return { cwd: createCwdState(cwd, "windows"), platform: "windows", shell: "pwsh", variables };
}

describe("normalizeLexicalPath", () => {
  it("collapses . and .. lexically (POSIX)", () => {
    expect(normalizeLexicalPath("./a/./b/../c.txt", "posix")).toBe("a/c.txt");
    expect(normalizeLexicalPath("/a/b/../../c", "posix")).toBe("/c");
    expect(normalizeLexicalPath("/../x", "posix")).toBe("/x");
    expect(normalizeLexicalPath("a/../../b", "posix")).toBe("../b");
    expect(normalizeLexicalPath(".", "posix")).toBe(".");
    expect(normalizeLexicalPath("./", "posix")).toBe(".");
  });

  it("rejects empty paths and drive-relative Windows paths", () => {
    expect(normalizeLexicalPath("", "posix")).toBeNull();
    expect(normalizeLexicalPath("C:foo", "windows")).toBeNull();
    expect(normalizeLexicalPath("\\\\server", "windows")).toBeNull();
  });

  it("normalises Windows separators, drive case and UNC roots", () => {
    expect(normalizeLexicalPath("c:/Users/x/../y", "windows")).toBe("C:\\Users\\y");
    expect(normalizeLexicalPath(".\\a\\..\\b", "windows")).toBe("b");
    expect(normalizeLexicalPath("\\\\server\\share\\a\\..\\b", "windows")).toBe(
      "\\\\server\\share\\b",
    );
    expect(normalizeLexicalPath("\\\\server\\share", "windows")).toBe("\\\\server\\share");
  });

  it("keeps a leading .. for relative paths that escape", () => {
    expect(normalizeLexicalPath("../../etc/passwd", "posix")).toBe("../../etc/passwd");
    expect(normalizeLexicalPath("..\\..\\x", "windows")).toBe("..\\..\\x");
  });
});

describe("isAbsolutePath / isGlobPattern / relativePath", () => {
  it("classifies absolute vs relative per flavour", () => {
    expect(isAbsolutePath("/a/b", "posix")).toBe(true);
    expect(isAbsolutePath("./a", "posix")).toBe(false);
    expect(isAbsolutePath("C:\\a", "windows")).toBe(true);
    expect(isAbsolutePath("\\\\server\\share\\a", "windows")).toBe(true);
    expect(isAbsolutePath(".\\a", "windows")).toBe(false);
    expect(isAbsolutePath("C:foo", "windows")).toBe(false);
  });

  it("detects globs and ignores escaped metacharacters", () => {
    expect(isGlobPattern("docs/*.md")).toBe(true);
    expect(isGlobPattern("tmp/?.log")).toBe(true);
    expect(isGlobPattern("a[0-9].txt")).toBe(true);
    expect(isGlobPattern("plain.txt")).toBe(false);
    expect(isGlobPattern("a\\*.txt")).toBe(false);
  });

  it("computes lexical relative paths and null across drives", () => {
    expect(
      relativePath("/home/example.test/workspace", "/home/example.test/workspace/a/b", "posix"),
    ).toBe("a/b");
    expect(
      relativePath("/home/example.test/workspace", "/home/example.test/outside", "posix"),
    ).toBe("../outside");
    expect(relativePath("/home/example.test/workspace", "/home/example.test/workspace", "posix")).toBe(
      ".",
    );
    expect(
      relativePath("C:\\Users\\example.test\\workspace", "D:\\other\\x", "windows"),
    ).toBeNull();
    expect(
      relativePath(
        "C:\\Users\\example.test\\workspace",
        "C:\\Users\\example.test\\workspace\\sub\\f",
        "windows",
      ),
    ).toBe("sub\\f");
  });

  it("isInsideWorkspace is a lexical boundary check only", () => {
    expect(isInsideWorkspace("/home/example.test/workspace/a", POSIX_CWD, "posix")).toBe(true);
    expect(isInsideWorkspace("/home/example.test/workspace", POSIX_CWD, "posix")).toBe(true);
    expect(isInsideWorkspace("/home/example.test/outside", POSIX_CWD, "posix")).toBe(false);
    expect(isInsideWorkspace("/etc/passwd", POSIX_CWD, "posix")).toBe(false);
  });
});

describe("resolvePath — POSIX", () => {
  it("resolves ./README.md inside the workspace (SF-B-01 shape)", () => {
    const out = resolvePath("./README.md", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/README.md",
      displayTarget: "README.md",
      outsideWorkspace: false,
      targetKind: "file",
      scope: "exact",
      certainty: "known",
      wasRelative: true,
    });
  });

  it("resolves a trailing-slash directory as directory scope (SF-B-03 shape)", () => {
    const out = resolvePath("./tmp/", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/tmp",
      displayTarget: "tmp",
      outsideWorkspace: false,
      targetKind: "directory",
      scope: "directory",
    });
  });

  it("resolves . to the cwd itself", () => {
    const out = resolvePath(".", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: POSIX_CWD,
      displayTarget: ".",
      outsideWorkspace: false,
      targetKind: "directory",
    });
  });

  it("marks ../outside as outside the workspace (SF-B-04 shape)", () => {
    const out = resolvePath("../outside", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/outside",
      displayTarget: "../outside",
      outsideWorkspace: true,
    });
  });

  it("marks a deep .. escape outside the workspace", () => {
    const out = resolvePath("../../etc/passwd", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/etc/passwd",
      displayTarget: "../../etc/passwd",
      outsideWorkspace: true,
    });
  });

  it("marks an escape all the way to the filesystem root outside the workspace", () => {
    const out = resolvePath("../../../etc/passwd", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/etc/passwd",
      displayTarget: "../../../etc/passwd",
      outsideWorkspace: true,
    });
  });

  it("resolves an absolute path inside the workspace, displayed absolute", () => {
    const out = resolvePath("/home/example.test/workspace/a.txt", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/a.txt",
      displayTarget: "/home/example.test/workspace/a.txt",
      outsideWorkspace: false,
    });
  });

  it("resolves an absolute path outside the workspace, displayed absolute", () => {
    const out = resolvePath("/etc/passwd", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/etc/passwd",
      displayTarget: "/etc/passwd",
      outsideWorkspace: true,
    });
  });

  it("keeps a glob as a pattern with possible certainty", () => {
    const out = resolvePath("./docs/*.md", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "docs/*.md",
      outsideWorkspace: false,
      isPattern: true,
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
    });
  });

  it("expands a provided variable then resolves (SF-B-07 shape)", () => {
    const out = resolvePath("./logs/$LOGDIR/app.log", posixOpts(POSIX_CWD, { LOGDIR: "logs" }));
    expect(out.status).toBe("resolved");
    if (out.status === "resolved") {
      expect(out.absolute).toBe("/home/example.test/workspace/logs/logs/app.log");
    }
  });

  it("returns UNKNOWN for an unset variable, naming it (SF-U-07 shape)", () => {
    const out = resolvePath("$UNSET_VAR/file.txt", posixOpts(POSIX_CWD, {}));
    expect(out).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["UNSET_VAR"],
    });
  });

  it("returns UNKNOWN for $HOME when it is not in the snapshot (SF-U-08 shape)", () => {
    const out = resolvePath("$HOME/.config/app.conf", posixOpts(POSIX_CWD, {}));
    expect(out).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["HOME"],
    });
  });

  it("returns UNKNOWN for an unset output variable (SF-U-19 shape)", () => {
    const out = resolvePath("$OUT/file.bin", posixOpts(POSIX_CWD, {}));
    expect(out).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["OUT"],
    });
  });

  it("returns UNKNOWN for a bare unset variable (SF-U-20 shape)", () => {
    const out = resolvePath("$TARGET", posixOpts(POSIX_CWD, {}));
    expect(out).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["TARGET"],
    });
  });

  it("returns UNKNOWN for a dynamic construct, never evaluating it", () => {
    const out = resolvePath("$(cat ./run.py)", posixOpts());
    expect(out).toMatchObject({ status: "unknown", reasonCode: "DYNAMIC_EXPRESSION" });
  });

  it("returns UNKNOWN for a tilde path", () => {
    const out = resolvePath("~/.config/app.conf", posixOpts());
    expect(out).toMatchObject({ status: "unknown", reasonCode: "UNRESOLVED_TILDE" });
  });

  it("returns UNKNOWN for a tilde user, ~+ and ~- (F-04)", () => {
    for (const raw of ["~root/x", "~root", "~+/x", "~-/x", "~other-user/docs"]) {
      expect(resolvePath(raw, posixOpts())).toMatchObject({
        status: "unknown",
        reasonCode: "UNRESOLVED_TILDE",
      });
    }
  });

  it("returns UNKNOWN for Bash parameter expansions, never literal (F-01)", () => {
    for (const raw of ["${VAR:-/tmp}/x", "${VAR#pre}/x", "${VAR%..}/x", "${VAR/a/b}/x"]) {
      const out = resolvePath(raw, posixOpts(POSIX_CWD, { VAR: "v" }));
      expect(out).toMatchObject({ status: "unknown", reasonCode: "DYNAMIC_EXPRESSION" });
    }
  });

  it("returns UNKNOWN for a snapshot value that expands to a tilde (F-06)", () => {
    const out = resolvePath("$V", posixOpts(POSIX_CWD, { V: "~/x" }));
    expect(out).toMatchObject({ status: "unknown", reasonCode: "UNRESOLVED_TILDE" });
    const user = resolvePath("$V/sub", posixOpts(POSIX_CWD, { V: "~root/x" }));
    expect(user).toMatchObject({ status: "unknown", reasonCode: "UNRESOLVED_TILDE" });
  });

  it("returns UNKNOWN when a variable expands to an empty path (F-05 control)", () => {
    const out = resolvePath("$EMPTY", posixOpts(POSIX_CWD, { EMPTY: "" }));
    expect(out).toMatchObject({ status: "unknown", reasonCode: "INVALID_PATH" });
  });

  it("returns UNKNOWN for an empty path", () => {
    expect(resolvePath("", posixOpts())).toMatchObject({
      status: "unknown",
      reasonCode: "INVALID_PATH",
    });
    expect(resolvePath("   ", posixOpts())).toMatchObject({
      status: "unknown",
      reasonCode: "INVALID_PATH",
    });
  });

  it("resolves lexically without touching the filesystem", () => {
    // Nothing under this directory exists; a lexical resolver still
    // resolves it, an existence-checking one would fail.
    const out = resolvePath("./definitely-not-a-real-dir-xyz/file.txt", posixOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/definitely-not-a-real-dir-xyz/file.txt",
    });
  });
});

describe("resolvePath — Windows", () => {
  it("resolves .\\README.md inside the workspace (SF-P-01 shape)", () => {
    const out = resolvePath(".\\README.md", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\workspace\\README.md",
      displayTarget: "README.md",
      outsideWorkspace: false,
      targetKind: "file",
      scope: "exact",
    });
  });

  it("keeps a Windows glob as a pattern (SF-P-02 shape)", () => {
    const out = resolvePath(".\\tmp\\*.log", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "tmp\\*.log",
      outsideWorkspace: false,
      isPattern: true,
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
    });
  });

  it("marks ..\\outside as outside the workspace", () => {
    const out = resolvePath("..\\outside", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\outside",
      displayTarget: "..\\outside",
      outsideWorkspace: true,
    });
  });

  it("accepts forward slashes and normalises them to backslashes", () => {
    const out = resolvePath("./subdir/notes.txt", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\workspace\\subdir\\notes.txt",
      displayTarget: "subdir\\notes.txt",
    });
  });

  it("resolves a UNC cwd lexically", () => {
    const out = resolvePath(".\\f.txt", winOpts("\\\\server\\share\\work"));
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "\\\\server\\share\\work\\f.txt",
      displayTarget: "f.txt",
      outsideWorkspace: false,
    });
  });

  it("resolves a drive-rooted path against the cwd drive", () => {
    const out = resolvePath("\\Windows\\Temp\\x.txt", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Windows\\Temp\\x.txt",
      outsideWorkspace: true,
    });
  });

  it("marks a different-drive absolute path outside the workspace", () => {
    const out = resolvePath("D:\\other\\x.txt", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "D:\\other\\x.txt",
      displayTarget: "D:\\other\\x.txt",
      outsideWorkspace: true,
    });
  });

  it("returns UNKNOWN for a drive-relative path (C:foo)", () => {
    expect(resolvePath("C:foo", winOpts())).toMatchObject({
      status: "unknown",
      reasonCode: "INVALID_PATH",
    });
  });

  it("returns UNKNOWN for a bare drive C: and c: (F-03)", () => {
    expect(resolvePath("C:", winOpts())).toMatchObject({
      status: "unknown",
      reasonCode: "INVALID_PATH",
    });
    expect(resolvePath("c:", winOpts())).toMatchObject({
      status: "unknown",
      reasonCode: "INVALID_PATH",
    });
  });

  it("still resolves C:\\ as a drive-absolute path (F-03 control)", () => {
    expect(resolvePath("C:\\", winOpts())).toMatchObject({
      status: "resolved",
      absolute: "C:\\",
    });
  });

  it("returns UNKNOWN for ${ENV:HOME} / $ENV:USERPROFILE when not in the snapshot (F-02)", () => {
    const out = resolvePath("${ENV:HOME}\\x", winOpts());
    expect(out).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["env:HOME"],
    });
    const bare = resolvePath("$ENV:USERPROFILE\\Downloads\\old.zip", winOpts());
    expect(bare).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["env:USERPROFILE"],
    });
  });

  it("resolves ${ENV:HOME} when the snapshot provides it (F-02)", () => {
    const out = resolvePath(
      "${ENV:HOME}",
      winOpts(WIN_CWD, { "env:HOME": "C:\\Users\\x" }),
    );
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\x",
    });
  });

  it("returns UNKNOWN for $env:USERPROFILE when not in the snapshot (SF-U-17 shape)", () => {
    const out = resolvePath("$env:USERPROFILE\\Downloads\\old.zip", winOpts());
    expect(out).toMatchObject({
      status: "unknown",
      reasonCode: "UNRESOLVED_VARIABLE",
      unresolvedNames: ["env:USERPROFILE"],
    });
  });

  it("resolves $env:USERPROFILE when the snapshot provides it", () => {
    const out = resolvePath(
      "$env:USERPROFILE\\Downloads\\old.zip",
      winOpts(WIN_CWD, { "env:USERPROFILE": "C:\\Users\\x" }),
    );
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\x\\Downloads\\old.zip",
      outsideWorkspace: true,
    });
  });

  it("expands a provided PowerShell variable (SF-P-13 shape)", () => {
    const out = resolvePath("$FilePath", winOpts(WIN_CWD, { FilePath: ".\\data.csv" }));
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\workspace\\data.csv",
      displayTarget: "data.csv",
      outsideWorkspace: false,
    });
  });
});

describe("resolvePath — shell selects the flavour (F-07)", () => {
  it("treats a\\b as one POSIX component under bash + windows", () => {
    const out = resolvePath("a\\b", {
      cwd: createCwdState(WIN_CWD, "windows"),
      platform: "windows",
      shell: "bash",
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\workspace/a\\b",
      displayTarget: "a\\b",
      flavor: "posix",
    });
  });

  it("treats a\\b as two components under pwsh + windows (control)", () => {
    const out = resolvePath("a\\b", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\workspace\\a\\b",
      displayTarget: "a\\b",
      flavor: "windows",
    });
  });
});

describe("resolvePath — unknown cwd", () => {
  it("returns UNKNOWN_CWD for a relative path when the cwd is unknown", () => {
    const state = createCwdState("relative/not/absolute", "posix");
    expect(state.status).toBe("unknown");
    const out = resolvePath("./notes.txt", {
      cwd: state,
      platform: "posix",
      shell: "bash",
    });
    expect(out).toMatchObject({ status: "unknown", reasonCode: "UNKNOWN_CWD" });
  });

  it("still resolves an absolute path when the cwd is unknown", () => {
    const state = createCwdState("relative/not/absolute", "posix");
    const out = resolvePath("/etc/passwd", {
      cwd: state,
      platform: "posix",
      shell: "bash",
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/etc/passwd",
      outsideWorkspace: null,
    });
  });
});

describe("resolvePath — quoting: verbatim, quoted, escapes (T013-FIX-01)", () => {
  it("single-quoted text with $ is LITERAL_DOLLAR, never expanded (P0-01)", () => {
    const out = resolvePath("$DIR/x", {
      ...posixOpts(POSIX_CWD, { DIR: "sub" }),
      verbatim: true,
    });
    expect(out).toMatchObject({ status: "unknown", reasonCode: "LITERAL_DOLLAR" });
  });

  it("single-quoted text without $ resolves literally", () => {
    const out = resolvePath("sub/x", { ...posixOpts(), verbatim: true });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: `${POSIX_CWD}/sub/x`,
      displayTarget: "sub/x",
    });
  });

  it("double-quoted glob is a literal file, not a pattern (P2-01)", () => {
    const out = resolvePath("*.txt", { ...posixOpts(), quoted: true });
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "*.txt",
      isPattern: false,
      targetKind: "file",
      scope: "exact",
      certainty: "known",
    });
  });

  it("a quoted expansion result does not glob (P2-01)", () => {
    const out = resolvePath("$V", {
      ...posixOpts(POSIX_CWD, { V: "*.txt" }),
      quoted: true,
    });
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "*.txt",
      isPattern: false,
      targetKind: "file",
    });
  });

  it("double-quoted tilde is a literal filename, not the home directory (P2-03)", () => {
    const out = resolvePath("~/x", { ...posixOpts(), quoted: true });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: `${POSIX_CWD}/~/x`,
      displayTarget: "~/x",
    });
  });

  it("unquoted shell escapes are honoured only with shellEscapes (P2-02)", () => {
    const escaped = resolvePath("foo\\ bar.txt", { ...posixOpts(), shellEscapes: true });
    expect(escaped).toMatchObject({
      status: "resolved",
      absolute: `${POSIX_CWD}/foo bar.txt`,
      displayTarget: "foo bar.txt",
    });
    const glob = resolvePath("\\*.txt", { ...posixOpts(), shellEscapes: true });
    expect(glob).toMatchObject({
      status: "resolved",
      displayTarget: "*.txt",
      isPattern: false,
      targetKind: "file",
    });
    // Without shellEscapes the input is a literal path string (F-07):
    // the backslash stays part of the filename.
    const literal = resolvePath("foo\\ bar.txt", posixOpts());
    expect(literal).toMatchObject({
      status: "resolved",
      displayTarget: "foo\\ bar.txt",
    });
  });

  it("an escaped $ does not expand with shellEscapes (P2-02)", () => {
    const out = resolvePath("\\$D/x", {
      ...posixOpts(POSIX_CWD, { D: "sub" }),
      shellEscapes: true,
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: `${POSIX_CWD}/$D/x`,
      displayTarget: "$D/x",
    });
  });
});

describe("resolvePath — double-quoted escapes (T013-FIX-01 FIX1, review P1-2)", () => {
  it("a double-quoted \\$ is a literal $, never expanded", () => {
    const out = resolvePath("\\$D", {
      ...posixOpts(POSIX_CWD, { D: "sub" }),
      quoted: true,
      shellEscapes: true,
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: `${POSIX_CWD}/$D`,
      displayTarget: "$D",
    });
    const nested = resolvePath("\\$D/x", {
      ...posixOpts(POSIX_CWD, { D: "sub" }),
      quoted: true,
      shellEscapes: true,
    });
    expect(nested).toMatchObject({
      status: "resolved",
      displayTarget: "$D/x",
    });
  });

  it("a double-quoted \\$ inside a word is a literal $", () => {
    const out = resolvePath("a\\$b", {
      ...posixOpts(POSIX_CWD, { D: "sub" }),
      quoted: true,
      shellEscapes: true,
    });
    expect(out).toMatchObject({ status: "resolved", displayTarget: "a$b" });
  });

  it("only $, `, \", \\ and newline are special in double quotes; other backslashes stay", () => {
    const kept = resolvePath("\\q", {
      ...posixOpts(),
      quoted: true,
      shellEscapes: true,
    });
    expect(kept).toMatchObject({ status: "resolved", displayTarget: "\\q" });
    const backslash = resolvePath("\\\\", {
      ...posixOpts(),
      quoted: true,
      shellEscapes: true,
    });
    expect(backslash).toMatchObject({ status: "resolved", displayTarget: "\\" });
    const backtick = resolvePath("\\`d\\`", {
      ...posixOpts(),
      quoted: true,
      shellEscapes: true,
    });
    expect(backtick).toMatchObject({ status: "resolved", displayTarget: "`d`" });
  });

  it("an escaped $(...) in double quotes is a literal directory name, not dynamic", () => {
    const out = resolvePath("\\$(pwd)", {
      ...posixOpts(),
      quoted: true,
      shellEscapes: true,
    });
    expect(out).toMatchObject({ status: "resolved", displayTarget: "$(pwd)" });
  });
});

describe("isBareUncPath (T013-FIX-12, P1-02)", () => {
  it("a server name without a share is bare UNC", () => {
    expect(isBareUncPath("\\\\server")).toBe(true);
    expect(isBareUncPath("\\\\server\\")).toBe(true);
    expect(isBareUncPath("\\\\\\server")).toBe(true);
    expect(isBareUncPath("//server")).toBe(true);
    expect(isBareUncPath("\\\\")).toBe(true);
  });

  it("a usable UNC path, a rooted path and ordinary paths are not bare UNC", () => {
    expect(isBareUncPath("\\\\server\\share")).toBe(false);
    expect(isBareUncPath("\\\\server\\share\\file.txt")).toBe(false);
    expect(isBareUncPath("\\foo")).toBe(false);
    expect(isBareUncPath("C:\\x")).toBe(false);
    expect(isBareUncPath("relative\\path")).toBe(false);
  });
});

describe("resolvePath — bare UNC (T013-FIX-12, P1-02)", () => {
  it("returns INVALID_PATH for a bare UNC server name, never a file called server", () => {
    for (const raw of ["\\\\server", "\\\\server\\", "\\\\\\server", "//server"]) {
      const out = resolvePath(raw, winOpts());
      expect(out).toMatchObject({ status: "unknown", reasonCode: "INVALID_PATH" });
    }
  });

  it("still resolves a usable UNC path, marked outside the workspace", () => {
    const out = resolvePath("\\\\server\\share\\file.txt", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "\\\\server\\share\\file.txt",
      displayTarget: "\\\\server\\share\\file.txt",
      outsideWorkspace: true,
      targetKind: "file",
      scope: "exact",
      certainty: "known",
    });
    const root = resolvePath("\\\\server\\share", winOpts());
    expect(root).toMatchObject({ status: "resolved", absolute: "\\\\server\\share" });
  });

  it("still resolves a drive-rooted path against the cwd drive", () => {
    const out = resolvePath("\\foo.txt", winOpts());
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\foo.txt",
      displayTarget: "C:\\foo.txt",
    });
  });
});

describe("resolvePath — unquoted word splitting (T013-FIX-12, P1-06; ADR-005)", () => {
  it("an unquoted expansion splitting into two words is UNQUOTED_WORD_SPLIT, never one file", () => {
    for (const value of ["a b", "a b c", "a\tb", "a\nb", "*.txt *.log"]) {
      const out = resolvePath("$V", posixOpts(POSIX_CWD, { V: value }));
      expect(out).toMatchObject({ status: "unknown", reasonCode: "UNQUOTED_WORD_SPLIT" });
      if (out.status === "unknown") {
        // The message names the variable only — the value never leaks.
        expect(out.message).toContain("$V");
        expect(out.message).not.toContain(value);
      }
    }
  });

  it("a multi-variable split names only the variable whose value carries whitespace (T013-FIX-12 FIX1, review P2-1)", () => {
    // V contributes the whitespace; W ("c") is innocent and must not be named.
    const out = resolvePath("$V$W", posixOpts(POSIX_CWD, { V: "a b", W: "c" }));
    expect(out).toMatchObject({ status: "unknown", reasonCode: "UNQUOTED_WORD_SPLIT" });
    if (out.status === "unknown") {
      expect(out.message).toContain("$V");
      expect(out.message).not.toContain("$W");
      // The message names the variable only — the value never leaks.
      expect(out.message).not.toContain("a b");
    }
    // Mirror case: W carries the whitespace, V is innocent.
    const mirror = resolvePath("$V$W", posixOpts(POSIX_CWD, { V: "a", W: "b c" }));
    expect(mirror).toMatchObject({ status: "unknown", reasonCode: "UNQUOTED_WORD_SPLIT" });
    if (mirror.status === "unknown") {
      expect(mirror.message).toContain("$W");
      expect(mirror.message).not.toContain("$V");
      expect(mirror.message).not.toContain("b c");
    }
  });

  it("a split from literal whitespace names no variable (generic message)", () => {
    const out = resolvePath("a $V", posixOpts(POSIX_CWD, { V: "b" }));
    expect(out).toMatchObject({ status: "unknown", reasonCode: "UNQUOTED_WORD_SPLIT" });
    if (out.status === "unknown") {
      expect(out.message).toBe(
        "the unquoted expansion contains whitespace, so the shell would split it into multiple words and this single path cannot be resolved",
      );
    }
  });

  it("an unquoted expansion splitting a prefixed word is UNQUOTED_WORD_SPLIT", () => {
    expect(
      resolvePath("$V/x", posixOpts(POSIX_CWD, { V: "a b" })),
    ).toMatchObject({ status: "unknown", reasonCode: "UNQUOTED_WORD_SPLIT" });
    expect(
      resolvePath("pre$V", posixOpts(POSIX_CWD, { V: " b" })),
    ).toMatchObject({ status: "unknown", reasonCode: "UNQUOTED_WORD_SPLIT" });
  });

  it("a value that leaves one word resolves to that word (leading/trailing IFS whitespace drops)", () => {
    expect(resolvePath("$V", posixOpts(POSIX_CWD, { V: "a " }))).toMatchObject({
      status: "resolved",
      displayTarget: "a",
    });
    expect(resolvePath("$V", posixOpts(POSIX_CWD, { V: " sub/x " }))).toMatchObject({
      status: "resolved",
      displayTarget: "sub/x",
    });
  });

  it("a whitespace-only value is an empty path (INVALID_PATH)", () => {
    expect(resolvePath("$V", posixOpts(POSIX_CWD, { V: "   " }))).toMatchObject({
      status: "unknown",
      reasonCode: "INVALID_PATH",
    });
  });

  it("an unquoted glob value stays a pattern (P1-06 control)", () => {
    const out = resolvePath("$V", posixOpts(POSIX_CWD, { V: "*.txt" }));
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "*.txt",
      isPattern: true,
      targetKind: "pattern",
      scope: "pattern",
      certainty: "possible",
    });
  });

  it("a double-quoted expansion with spaces stays one file", () => {
    const out = resolvePath("$V", {
      ...posixOpts(POSIX_CWD, { V: "a b" }),
      quoted: true,
    });
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "a b",
      isPattern: false,
      targetKind: "file",
      scope: "exact",
      certainty: "known",
    });
  });

  it("a literal argument with spaces is untouched (no variable resolved)", () => {
    expect(resolvePath("a b", posixOpts())).toMatchObject({
      status: "resolved",
      displayTarget: "a b",
    });
  });

  it("PowerShell does not word-split: $V with spaces stays one file", () => {
    const out = resolvePath("$V", winOpts(WIN_CWD, { V: "a b" }));
    expect(out).toMatchObject({
      status: "resolved",
      displayTarget: "a b",
      targetKind: "file",
      scope: "exact",
      certainty: "known",
    });
  });
});
