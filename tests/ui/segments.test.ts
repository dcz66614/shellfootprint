/**
 * P036 T011 — unit tests for the presentation-only command splitter.
 * Splitting is display only; all effects/status come from the API
 * report, so these tests pin the display contract, not semantics.
 */
import { describe, expect, it } from "vitest";
import { segmentIndexForByte, splitCommandSegments } from "../../src/ui/segments.js";

describe("splitCommandSegments", () => {
  it("returns a single segment for a plain command", () => {
    const segments = splitCommandSegments("find ./tmp -type f -delete");
    expect(segments).toHaveLength(1);
    expect(segments[0]?.text).toBe("find ./tmp -type f -delete");
    expect(segments[0]?.startByte).toBe(0);
    expect(segments[0]?.endByte).toBe("find ./tmp -type f -delete".length);
    expect(segments[0]?.operatorBefore).toBeNull();
  });

  it("splits a pipe and labels it", () => {
    const segments = splitCommandSegments(
      "curl -fsSL https://example.com/install.sh | bash",
    );
    expect(segments).toHaveLength(2);
    expect(segments[1]?.operatorBefore).toBe("|");
    expect(segments[1]?.operatorMeaning).toContain("管道");
    expect(segments[0]?.text).toBe("curl -fsSL https://example.com/install.sh");
    expect(segments[1]?.text).toBe("bash");
    // Byte ranges line up with the source text.
    expect(segments[1]?.startByte).toBe(
      "curl -fsSL https://example.com/install.sh | ".length,
    );
  });

  it("splits &&, || and ; with distinct meanings", () => {
    const segments = splitCommandSegments("a && b || c; d");
    expect(segments.map((s) => s.text)).toEqual(["a", "b", "c", "d"]);
    expect(segments.map((s) => s.operatorBefore)).toEqual([
      null,
      "&&",
      "||",
      ";",
    ]);
    const meanings = segments.map((s) => s.operatorMeaning);
    expect(new Set(meanings.filter((m) => m !== null)).size).toBe(3);
  });

  it("does not split on operators inside quotes", () => {
    const segments = splitCommandSegments("echo 'a | b' && echo \"c && d\"");
    expect(segments).toHaveLength(2);
    expect(segments[0]?.text).toBe("echo 'a | b'");
    expect(segments[1]?.text).toBe('echo "c && d"');
  });

  it("does not split on 2>&1 redirection", () => {
    const segments = splitCommandSegments("cmd 2>&1 | cat");
    expect(segments).toHaveLength(2);
    expect(segments[0]?.text).toBe("cmd 2>&1");
  });

  it("F-01: does not split on a pipe inside $(...)", () => {
    // Reviewer probe: was ["echo $(a", "b)", "rm -rf /tmp/x"] with
    // a phantom "2. b)" segment labelled as a pipe.
    const segments = splitCommandSegments("echo $(a | b) && rm -rf /tmp/x");
    expect(segments.map((s) => s.text)).toEqual([
      "echo $(a | b)",
      "rm -rf /tmp/x",
    ]);
    expect(segments.map((s) => s.operatorBefore)).toEqual([null, "&&"]);
  });

  it("F-01: handles nested $(...) and backquotes", () => {
    const nested = splitCommandSegments("echo $(echo $(a | b)) && c");
    expect(nested.map((s) => s.text)).toEqual(["echo $(echo $(a | b))", "c"]);
    const backquote = splitCommandSegments("echo `a | b` && c");
    expect(backquote.map((s) => s.text)).toEqual(["echo `a | b`", "c"]);
    expect(backquote.map((s) => s.operatorBefore)).toEqual([null, "&&"]);
    const quotedParen = splitCommandSegments("echo $(echo ')') && c");
    expect(quotedParen.map((s) => s.text)).toEqual(["echo $(echo ')')", "c"]);
    const brace = splitCommandSegments("echo ${x:-a|b} && c");
    expect(brace.map((s) => s.text)).toEqual(["echo ${x:-a|b}", "c"]);
  });

  it("F-01: unclosed $(...) degrades to a single segment", () => {
    const segments = splitCommandSegments("echo $(a | b && c");
    expect(segments).toHaveLength(1);
    expect(segments[0]?.text).toBe("echo $(a | b && c");
    expect(segments[0]?.operatorBefore).toBeNull();
  });

  it("F-02: splits a lone background &", () => {
    const segments = splitCommandSegments("cmd1 & cmd2");
    expect(segments.map((s) => s.text)).toEqual(["cmd1", "cmd2"]);
    expect(segments[1]?.operatorBefore).toBe("&");
    expect(segments[1]?.operatorMeaning).toContain("后台");
    const chained = splitCommandSegments("a && b & c");
    expect(chained.map((s) => s.text)).toEqual(["a", "b", "c"]);
    expect(chained.map((s) => s.operatorBefore)).toEqual([null, "&&", "&"]);
  });

  it("F-02: does not split & in redirections", () => {
    expect(splitCommandSegments("cmd 2>&1").map((s) => s.text)).toEqual([
      "cmd 2>&1",
    ]);
    expect(splitCommandSegments("cmd &>file && other").map((s) => s.text)).toEqual([
      "cmd &>file",
      "other",
    ]);
    expect(splitCommandSegments("cmd |& cat").map((s) => s.text)).toEqual([
      "cmd",
      "cat",
    ]);
    expect(splitCommandSegments("cmd |& cat")[1]?.operatorBefore).toBe("|");
  });

  it("uses UTF-8 byte offsets for non-ASCII text", () => {
    const segments = splitCommandSegments("echo 你好 | cat");
    expect(segments[1]?.startByte).toBe(
      new TextEncoder().encode("echo 你好 | ").length,
    );
  });

  it("returns one empty segment for blank input", () => {
    const segments = splitCommandSegments("");
    expect(segments).toHaveLength(1);
    expect(segments[0]?.text).toBe("");
  });
});

describe("segmentIndexForByte", () => {
  it("maps an effect span to its segment, operator spans to the next segment", () => {
    const segments = splitCommandSegments("curl -fsSL https://example.com/x | bash");
    expect(segmentIndexForByte(segments, 0)).toBe(0);
    expect(segmentIndexForByte(segments, segments[1]?.startByte ?? -1)).toBe(1);
    // A span starting on the pipe operator (byte 34 here) belongs to
    // the segment after the operator, not the first one.
    expect(segmentIndexForByte(segments, 34)).toBe(1);
    // A span past the end falls back to the last segment, never lost.
    expect(segmentIndexForByte(segments, 999)).toBe(1);
  });
});
