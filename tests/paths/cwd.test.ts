/**
 * T005 — cwd state machine tests.
 * Covers: initial cwd validation, literal cd / Set-Location updates,
 * dynamic or unresolved cd targets making the cwd indeterminate,
 * `cd -`, no-argument cd, reset by a later absolute cd, and
 * markCwdUnreliable (pipeline / subshell / function / loop / branch).
 * Oracle shapes: SF-B-16 (cd ./subdir && cat) and SF-P-14
 * (Set-Location .\subdir; Get-Content).
 */
import { describe, expect, it } from "vitest";
import {
  applyCd,
  createCwdState,
  currentCwd,
  markCwdUnreliable,
  resolvePath,
  workspaceRootOf,
  type CwdState,
} from "../../src/paths/resolve";

const POSIX_CWD = "/home/example.test/workspace";
const WIN_CWD = "C:\\Users\\example.test\\workspace";

describe("createCwdState", () => {
  it("accepts an absolute initial cwd and keeps it as the workspace root", () => {
    const state = createCwdState(POSIX_CWD, "posix");
    expect(state.status).toBe("known");
    expect(currentCwd(state)).toBe(POSIX_CWD);
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
  });

  it("normalises the initial cwd lexically", () => {
    const state = createCwdState("/home/example.test/workspace/./sub/..", "posix");
    expect(currentCwd(state)).toBe(POSIX_CWD);
  });

  it("marks a relative initial cwd unknown with no workspace root", () => {
    const state = createCwdState("workspace", "posix");
    expect(state.status).toBe("unknown");
    expect(currentCwd(state)).toBeNull();
    expect(workspaceRootOf(state)).toBeNull();
  });

  it("marks an empty initial cwd unknown", () => {
    expect(createCwdState("", "posix").status).toBe("unknown");
  });

  it("marks a bare drive C: unknown instead of silently using C:\\ (F-03)", () => {
    const state = createCwdState("C:", "windows");
    expect(state.status).toBe("unknown");
    expect(currentCwd(state)).toBeNull();
    expect(workspaceRootOf(state)).toBeNull();
  });
});

describe("applyCd — literal updates", () => {
  it("updates the cwd for a relative literal and keeps the workspace root", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "./subdir", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("known");
    expect(currentCwd(state)).toBe("/home/example.test/workspace/subdir");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
  });

  it("resolves a later path against the updated cwd (SF-B-16 shape)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "./subdir", { shell: "bash", platform: "posix" });
    const out = resolvePath("./notes.txt", {
      cwd: state,
      platform: "posix",
      shell: "bash",
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/workspace/subdir/notes.txt",
      displayTarget: "subdir/notes.txt",
      outsideWorkspace: false,
    });
  });

  it("resolves a later path after Set-Location (SF-P-14 shape)", () => {
    let state = createCwdState(WIN_CWD, "windows");
    state = applyCd(state, ".\\subdir", { shell: "pwsh", platform: "windows" });
    expect(currentCwd(state)).toBe("C:\\Users\\example.test\\workspace\\subdir");
    const out = resolvePath(".\\notes.txt", {
      cwd: state,
      platform: "windows",
      shell: "pwsh",
    });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "C:\\Users\\example.test\\workspace\\subdir\\notes.txt",
      displayTarget: "subdir\\notes.txt",
      outsideWorkspace: false,
    });
  });

  it("an absolute literal cd resets the cwd outright", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "/tmp/work", { shell: "bash", platform: "posix" });
    expect(currentCwd(state)).toBe("/tmp/work");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
    const out = resolvePath("./x.txt", { cwd: state, platform: "posix", shell: "bash" });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/tmp/work/x.txt",
      displayTarget: "../../../tmp/work/x.txt",
      outsideWorkspace: true,
    });
  });

  it(".. moves the cwd up lexically, past the workspace root if written", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "..", { shell: "bash", platform: "posix" });
    expect(currentCwd(state)).toBe("/home/example.test");
    const out = resolvePath("./outside", { cwd: state, platform: "posix", shell: "bash" });
    expect(out).toMatchObject({ status: "resolved", outsideWorkspace: true });
  });

  it("expands a provided variable in a cd target, then applies it", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "./$DIR", {
      shell: "bash",
      platform: "posix",
      variables: { DIR: "subdir" },
    });
    expect(currentCwd(state)).toBe("/home/example.test/workspace/subdir");
  });

  it("bash + windows joins a\\b POSIX-style, pwsh joins it Windows-style (F-07)", () => {
    let bashState = createCwdState(WIN_CWD, "windows");
    bashState = applyCd(bashState, "a\\b", { shell: "bash", platform: "windows" });
    expect(bashState.status).toBe("known");
    expect(currentCwd(bashState)).toBe("C:\\Users\\example.test\\workspace/a\\b");
    let pwshState = createCwdState(WIN_CWD, "windows");
    pwshState = applyCd(pwshState, "a\\b", { shell: "pwsh", platform: "windows" });
    expect(currentCwd(pwshState)).toBe("C:\\Users\\example.test\\workspace\\a\\b");
  });
});

describe("applyCd — indeterminate targets", () => {
  it("an unresolved variable makes the cwd unknown", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$UNSET_DIR", { shell: "bash", platform: "posix", variables: {} });
    expect(state.status).toBe("unknown");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
    const out = resolvePath("./notes.txt", { cwd: state, platform: "posix", shell: "bash" });
    expect(out).toMatchObject({ status: "unknown", reasonCode: "UNKNOWN_CWD" });
  });

  it("a command substitution in cd makes the cwd unknown", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$(pwd)", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
  });

  it("cd - makes the cwd unknown (previous directory is runtime state)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "-", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
  });

  it("cd with no argument makes the cwd unknown (home is not in the snapshot)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
  });

  it("a glob cd target makes the cwd unknown", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "./sub*", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
  });

  it("a tilde cd target makes the cwd unknown", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "~", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
  });

  it("a tilde-user, ~+ or ~- cd target makes the cwd unknown (F-04)", () => {
    for (const target of ["~root/x", "~+/x", "~-/x"]) {
      let state = createCwdState(POSIX_CWD, "posix");
      state = applyCd(state, target, { shell: "bash", platform: "posix" });
      expect(state.status).toBe("unknown");
    }
  });

  it("cd $EMPTY with an empty snapshot value makes the cwd unknown (F-05)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$EMPTY", {
      shell: "bash",
      platform: "posix",
      variables: { EMPTY: "" },
    });
    expect(state.status).toBe("unknown");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
  });

  it("cd to a snapshot value that expands to a tilde makes the cwd unknown (F-06)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$V", {
      shell: "bash",
      platform: "posix",
      variables: { V: "~/x" },
    });
    expect(state.status).toBe("unknown");
    state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$V", {
      shell: "bash",
      platform: "posix",
      variables: { V: "~root/x" },
    });
    expect(state.status).toBe("unknown");
  });

  it("cd -- makes the cwd unknown (F-08)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "--", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
  });

  it("a later absolute cd resets an unknown cwd back to known", () => {
    let state: CwdState = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$UNSET_DIR", { shell: "bash", platform: "posix", variables: {} });
    expect(state.status).toBe("unknown");
    state = applyCd(state, "/home/example.test/other", {
      shell: "bash",
      platform: "posix",
    });
    expect(state.status).toBe("known");
    expect(currentCwd(state)).toBe("/home/example.test/other");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
    const out = resolvePath("./x.txt", { cwd: state, platform: "posix", shell: "bash" });
    expect(out).toMatchObject({
      status: "resolved",
      absolute: "/home/example.test/other/x.txt",
      outsideWorkspace: true,
    });
  });

  it("a relative cd while the cwd is unknown stays unknown", () => {
    let state: CwdState = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$UNSET_DIR", { shell: "bash", platform: "posix", variables: {} });
    state = applyCd(state, "./subdir", { shell: "bash", platform: "posix" });
    expect(state.status).toBe("unknown");
  });

  it("a bare UNC cd target makes the cwd unknown (T013-FIX-12, P1-02)", () => {
    for (const target of ["\\\\server", "\\\\\\server"]) {
      let state = createCwdState(WIN_CWD, "windows");
      state = applyCd(state, target, { shell: "pwsh", platform: "windows" });
      expect(state.status).toBe("unknown");
      expect(workspaceRootOf(state)).toBe(WIN_CWD);
    }
  });

  it("an unquoted cd target that would word-split makes the cwd unknown (T013-FIX-12, P1-06)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$V", {
      shell: "bash",
      platform: "posix",
      variables: { V: "a b" },
    });
    expect(state.status).toBe("unknown");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
  });

  it("a quoted cd target with spaces moves the cwd into that one directory (P1-06 control)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$V", {
      shell: "bash",
      platform: "posix",
      variables: { V: "a b" },
      quoted: true,
    });
    expect(state.status).toBe("known");
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/a b`);
  });

  it("a cd target whose value leaves one word moves into that word (P1-06 control)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$V", {
      shell: "bash",
      platform: "posix",
      variables: { V: "a " },
    });
    expect(state.status).toBe("known");
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/a`);
  });
});

describe("markCwdUnreliable", () => {
  it("makes the cwd unknown but preserves the workspace root", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "./subdir", { shell: "bash", platform: "posix" });
    state = markCwdUnreliable(state);
    expect(state.status).toBe("unknown");
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
    // Relative paths are now UNKNOWN, absolute paths still resolve.
    expect(
      resolvePath("./notes.txt", { cwd: state, platform: "posix", shell: "bash" }),
    ).toMatchObject({ status: "unknown", reasonCode: "UNKNOWN_CWD" });
    expect(
      resolvePath("/etc/passwd", { cwd: state, platform: "posix", shell: "bash" }),
    ).toMatchObject({ status: "resolved", absolute: "/etc/passwd", outsideWorkspace: true });
  });

  it("a later absolute cd after an unreliable region resets the cwd", () => {
    let state: CwdState = createCwdState(POSIX_CWD, "posix");
    state = markCwdUnreliable(state);
    state = applyCd(state, "/home/example.test/workspace", {
      shell: "bash",
      platform: "posix",
    });
    expect(currentCwd(state)).toBe(POSIX_CWD);
  });
});

describe("applyCd — quoting: verbatim, quoted, escapes (T013-FIX-01)", () => {
  it("a single-quoted $ target makes the cwd indeterminate, never the expanded location (P0-01)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$D", {
      shell: "bash",
      platform: "posix",
      variables: { D: "sub" },
      verbatim: true,
    });
    expect(state.status).toBe("unknown");
    expect(currentCwd(state)).toBeNull();
    expect(workspaceRootOf(state)).toBe(POSIX_CWD);
  });

  it("a single-quoted literal target without $ moves the cwd literally", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "sub", { shell: "bash", platform: "posix", verbatim: true });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/sub`);
  });

  it("a double-quoted variable target expands and moves the cwd", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$D", {
      shell: "bash",
      platform: "posix",
      variables: { D: "sub" },
      quoted: true,
    });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/sub`);
  });

  it("a double-quoted tilde target is a literal directory (P2-03)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "~/x", { shell: "bash", platform: "posix", quoted: true });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/~/x`);
  });

  it("unquoted shell escapes are honoured only with shellEscapes (P2-02)", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "a\\ b", { shell: "bash", platform: "posix", shellEscapes: true });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/a b`);
    state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "\\$D", {
      shell: "bash",
      platform: "posix",
      variables: { D: "sub" },
      shellEscapes: true,
    });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/$D`);
    // Without shellEscapes the backslash is a literal filename
    // character (F-07): `a\b` stays one component.
    state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "a\\b", { shell: "bash", platform: "posix" });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/a\\b`);
  });
});

describe("applyCd — double-quoted escapes (T013-FIX-01 FIX1, review P1-2)", () => {
  it("a double-quoted \\$ target moves the cwd to the literal $ directory", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "\\$D", {
      shell: "bash",
      platform: "posix",
      variables: { D: "sub" },
      quoted: true,
      shellEscapes: true,
    });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/$D`);
  });

  it("an escaped $(...) target in double quotes is a literal directory, not dynamic", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "\\$(pwd)", {
      shell: "bash",
      platform: "posix",
      quoted: true,
      shellEscapes: true,
    });
    expect(currentCwd(state)).toBe(`${POSIX_CWD}/$(pwd)`);
  });

  it("a real $(...) in double quotes still makes the cwd indeterminate", () => {
    let state = createCwdState(POSIX_CWD, "posix");
    state = applyCd(state, "$(pwd)", {
      shell: "bash",
      platform: "posix",
      quoted: true,
      shellEscapes: true,
    });
    expect(state.status).toBe("unknown");
    expect(currentCwd(state)).toBeNull();
  });
});
