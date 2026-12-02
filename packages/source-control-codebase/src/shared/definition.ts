import { SourceControlProviderKind } from "@t3tools/contracts";
import {
  defineSourceControl,
  isChangeRequestInProjectRepository,
  isChangeRequestOnProjectHost,
  type ParsedChangeRequestUrl,
  projectChangeRequestHost,
} from "@t3tools/source-control-core/shared/definition";
export const HOST = "code.byted.org";
const BASE = `https://${HOST}`;
const KIND = SourceControlProviderKind.make("codebase");
const MR_PATH = /^\/([\w.-]+(?:\/[\w.-]+)+)\/merge_requests\/(\d+)(?:\/|$)/u;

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
  repositoryUrlFromPage: (url) => parseChangeRequestUrl(url)?.repositoryUrl ?? null,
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
