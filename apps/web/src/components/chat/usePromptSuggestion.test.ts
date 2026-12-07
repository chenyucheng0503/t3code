import { expect, it } from "vite-plus/test";
import { promptSuggestionToAccept } from "./usePromptSuggestion";

it("does not fill the composer during composition or after typing", () => {
  expect(promptSuggestionToAccept("继续", "", true)).toBeNull();
  expect(promptSuggestionToAccept("继续", "写")).toBeNull();
  expect(promptSuggestionToAccept("继续", "")).toBe("继续");
});
