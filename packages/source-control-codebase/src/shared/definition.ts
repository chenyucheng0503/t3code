import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  defineSourceControl,
  isChangeRequestInProjectRepository,
  isChangeRequestOnProjectHost,
  parseCommitPath,
  type ParsedChangeRequestUrl,
  type ParsedCompareUrl,
  projectChangeRequestHost,
} from "@t3tools/source-control-core/shared/definition";
export const HOST = "code.byted.org";
const BASE = `https://${HOST}`;
const KIND = SourceControlProviderKind.make("codebase");
const MR_PATH = /^\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?merge_requests\/(\d+)(?:\/|$)/u;
const COMMIT_PATH = /^\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?commit\/([0-9a-f]+)\/?$/iu;

export function parseChangeRequestUrl(url: URL): ParsedChangeRequestUrl | null {
  if (url.origin !== BASE) return null;
  const match = MR_PATH.exec(url.pathname);
  const repository = match?.[1];
  const number = Number(match?.[2]);
  return repository && Number.isSafeInteger(number) && number > 0
    ? {
        host: HOST,
        repository: repository.toLowerCase(),
        number,
        repositoryUrl: `${BASE}/${repository}`,
      }
    : null;
}

export function validCompareRef(ref: string): boolean {
  return ref.length > 0 && !ref.startsWith("-") && !/[\s\p{Cc}]/u.test(ref);
}

function parseCompareUrl(url: URL): ParsedCompareUrl | null {
  if (url.origin !== BASE) return null;
  const match = /^\/([\w.-]+(?:\/[\w.-]+)+?)\/(?:-\/)?compare(?:\/(.*))?$/u.exec(
    url.pathname.replace(/\/+$/u, ""),
  );
  const repository = match?.[1];
  if (!repository) return null;
  let baseRef: string;
  let headRef: string;
  let straight: boolean;
  try {
    const spec = match[2];
    if (spec) {
      const separator = spec.includes("...") ? "..." : "..";
      const split = spec.indexOf(separator);
      if (split < 0) return null;
      baseRef = decodeURIComponent(spec.slice(0, split));
      headRef = decodeURIComponent(spec.slice(split + separator.length));
      straight = separator === "..";
    } else {
      // URLSearchParams tolerates malformed escapes. Reject them before decoding the refs.
      decodeURIComponent(url.search);
      const query = url.searchParams;
      const fromTo = query.has("from") || query.has("to");
      baseRef = query.get(fromTo ? "from" : "base") ?? "";
      headRef = query.get(fromTo ? "to" : "head") ?? "";
      straight = ["1", "true"].includes(query.get("straight") ?? "");
    }
  } catch {
    return null;
  }
  if (!validCompareRef(baseRef) || !validCompareRef(headRef)) return null;
  return {
    host: HOST,
    repository: repository.toLowerCase(),
    repositoryUrl: BASE + "/" + repository,
    baseRef,
    headRef,
    straight,
    url: url.href,
  };
}

export const definition = defineSourceControl({
  kind: KIND,
  label: "Codebase",
  pickerLabel: "Codebase",
  icon: null,
  searchKeywords: ["codebase", "merge request"],
  changeRequest: {
    shortLabel: "MR",
    shortLabelWithArticle: "an MR",
    singular: "merge request",
    plural: "merge requests",
  },
  repositoryPathHint: "owner/repo",
  publicHost: HOST,
  publishDescription: HOST,
  publishHost: () => HOST,
  newRepositoryOwner: (account) => ({ owner: account }),
  defaultCloneTransport: "https",
  changeRequestUrl: ({ repository, number }) => `${BASE}/${repository}/merge_requests/${number}`,
  parseChangeRequestUrl,
  parseCompareUrl,
  parseCommitUrl: (url) => (url.origin === BASE ? parseCommitPath(url, COMMIT_PATH) : null),
  repositoryUrlFromPage: (url) =>
    parseCompareUrl(url)?.repositoryUrl ?? parseChangeRequestUrl(url)?.repositoryUrl ?? null,
  changeRequestUrlFromReferenceAutolink: () => null,
  changeRequestActions: new Set([]),
  checkoutCommand: () => null,

  authorProfileUrl: () => null,
  reviewSummaryRequired: () => false,
  checkoutCommandArgument: () => null,
  isChangeRequestReference: (url) => {
    try {
      return parseChangeRequestUrl(new URL(url)) !== null;
    } catch {
      return false;
    }
  },
  checkoutChangeRequestHost: (identity) => projectChangeRequestHost(identity, KIND),
  recognizeRemote: ({ hostname }) =>
    hostname === HOST ? { kind: KIND, name: "Codebase", baseUrl: BASE } : null,
  isChangeRequestInRepository: (identity, link) =>
    isChangeRequestInProjectRepository(projectChangeRequestHost(identity, KIND), identity, link),
  canReadChangeRequestOnHost: (identity, link) =>
    isChangeRequestOnProjectHost(projectChangeRequestHost(identity, KIND), identity, link),
});
