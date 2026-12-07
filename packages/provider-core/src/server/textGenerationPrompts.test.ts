import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  buildNextTurnSuggestionPrompt,
  nextTurnSuggestionInstructions,
  buildPrContentPrompt,
} from "./textGenerationPrompts.ts";
import { normalizeCliError } from "./textGenerationUtils.ts";

describe("normalizeCliError", () => {
  it("does not expose CLI failure details in the public error message", () => {
    const result = normalizeCliError(
      "codex",
      "generateCommitMessage",
      new Error("request failed with access_token=secret-token"),
      "Failed to generate a commit message",
    );

    expect(result.detail).toBe("Failed to generate a commit message");
    expect(result.message).not.toContain("secret-token");
  });
});

describe("buildPrContentPrompt", () => {
  const change = {
    baseBranch: "main",
    headBranch: "feature/subtract",
    commitSummary: "Add subtract helper",
    diffSummary: "math.ts | 4 ++++",
    diffPatch: "+export function subtract(a: number, b: number) {",
  };
  const requiredHeadings =
    "body must be markdown and include headings '## Summary' and '## Testing'";

  it("lets custom instructions replace the default body format", () => {
    const { prompt } = buildPrContentPrompt({
      ...change,
      policy: {
        kind: "custom",
        inferRepositoryConventions: false,
        changeRequestInstructions:
          "Always leave the PR/MR description completely empty. Do not include headings, summaries, testing notes, or attribution.",
      },
    });
    expect(prompt).toContain("Always leave the PR/MR description completely empty.");
    expect(prompt).not.toContain(requiredHeadings);
  });
});

it("selects prediction instructions while retaining the JSON output contract", () => {
  for (const instructions of [undefined, "  ", "  Ask about the failing test.  "]) {
    const { prompt } = buildNextTurnSuggestionPrompt({
      cwd: ".",
      modelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      recentTurns: [],
      instructions,
    });
    expect(prompt.split("\nUse null")[0]).toBe(
      instructions?.trim() || nextTurnSuggestionInstructions,
    );
    expect(prompt).toContain("Use null for silence, never an empty string or placeholder.");
  }
  expect(nextTurnSuggestionInstructions).toContain(
    "A specific question that seeks new information",
  );
});
