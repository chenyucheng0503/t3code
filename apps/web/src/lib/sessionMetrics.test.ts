import { expect, it } from "vite-plus/test";

import { formatSessionTps } from "./sessionMetrics";

it("rounds the compact speed at ten and retains one decimal in localized details", () => {
  expect(formatSessionTps(124.7, "en", true)).toBe("125");
  expect(formatSessionTps(9.85, "en", true)).toBe("9.8");
  expect(formatSessionTps(9, "en", true)).toBe("9");
  expect(formatSessionTps(9.15, "en", true)).toBe("9.2");
  expect(formatSessionTps(10, "en")).toBe("10.0");
  expect(formatSessionTps(9.15, "de")).toBe("9,2");
});
