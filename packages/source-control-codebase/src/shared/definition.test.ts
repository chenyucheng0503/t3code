import { expect, it } from "vite-plus/test";
import { definition } from "./definition.ts";

const repo = "https://code.byted.org/Org/Sub/Repo";
it.each([
  ["/compare/master...dev/", "master", "dev", false],
  ["/compare/master..dev", "master", "dev", true],
  ["/-/compare/release/1.0...fix/foo?q=x#file", "release/1.0", "fix/foo", false],
  ["/-/compare/release%2F1.0..feat%2Fbar", "release/1.0", "feat/bar", true],
  ["/compare/9c5d2b3b...315952d6", "9c5d2b3b", "315952d6", false],
  ["/compare?from=main&to=v1.2&straight=true", "main", "v1.2", true],
  ["/-/compare/?base=a%2Fb&head=c%2Bd&straight=1", "a/b", "c+d", true],
  ["/compare?base=prev&head=next", "prev", "next", false],
] as const)("reads %s", (suffix, baseRef, headRef, straight) => {
  const url = new URL(repo + suffix);
  expect(definition.parseCompareUrl(url)).toEqual({
    host: "code.byted.org",
    repository: "org/sub/repo",
    repositoryUrl: repo,
    url: url.href,
    baseRef,
    headRef,
    straight,
  });
  expect(definition.repositoryUrlFromPage(url)).toBe(repo);
});
it.each([
  "https://code.byted.org.evil.test/ad/nora/compare/a...b",
  "http://code.byted.org/ad/nora/compare/a...b",
  "https://code.byted.org/repo/compare/a...b",
  ...[
    "/compare/a...",
    "/compare/...b",
    "/compare/%2Doption...b",
    "/compare/a...b%09c",
    "/compare/a...%G0",
    "/compare?base=main&head=%ff",
    "/compare?from=main",
    "/compare?a=b",
    "/compare?base=a&head=-option",
    "/compare?from=a&to=b%00c",
  ].map((path) => repo + path),
])("rejects %s", (url) => expect(definition.parseCompareUrl(new URL(url))).toBeNull());
