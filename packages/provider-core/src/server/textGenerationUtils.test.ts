import { describe, expect, it } from "vite-plus/test";

import {
  sanitizeNextTurnSuggestion,
  limitSection,
  sanitizeCommitSubject,
  sanitizeThreadTitle,
} from "./textGenerationUtils.ts";

describe("limitSection", () => {
  it("cuts a long section without splitting an emoji", () => {
    expect(limitSection(`${"a".repeat(9)}🚀 more`, 10)).toBe(`${"a".repeat(9)}\n\n[truncated]`);
  });
});

describe("sanitizeCommitSubject", () => {
  // regression: #19181 truncation split grapheme clusters at the subject limit
  it.each([
    { name: "an emoji", prefixLength: 71, character: "🚀" },
    { name: "an accented character", prefixLength: 71, character: "e\u0301" },
    { name: "a joined emoji", prefixLength: 65, character: "👨‍👩‍👧‍👦" },
  ])("keeps $name intact at the subject limit", ({ prefixLength, character }) => {
    const prefix = "a".repeat(prefixLength);

    expect(sanitizeCommitSubject(`${prefix}${character} more`)).toBe(prefix);
  });
});

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );

  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});

it("discards standalone acknowledgments and placeholders while preserving actionable text", () => {
  for (const raw of [
    "",
    "N/A",
    "none.",
    "无",
    "（明白了！）",
    "好的。",
    "谢谢！",
    "GOT IT.",
    "OK got it",
    "Sounds good!",
    "LGTM",
    "…",
  ]) {
    expect(sanitizeNextTurnSuggestion(raw)).toBeNull();
  }
  for (const raw of ["好的，帮我跑下测试", "Looks good, commit it.", "Which tests failed?"]) {
    expect(sanitizeNextTurnSuggestion(raw)).toBe(raw);
  }
});
