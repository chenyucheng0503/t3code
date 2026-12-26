import { useContext, useState } from "react";
import { useAtomValue, RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import type { CodeViewItem, SelectedLineRange } from "@pierre/diffs";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  PullRequestCompareDiffInput,
  PullRequestCompareDiffResult,
} from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { orderDiffFilesForReview } from "@t3tools/client-runtime/diff-file-order";
import { observeIntersection } from "~/lib/observeIntersection";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import { T, msg, useGT, useMessages, part, plural } from "gt-react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useClientSettings } from "~/hooks/useSettings";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useRenderedAppearance } from "~/hooks/useTheme";
import {
  buildFileDiffRenderKey,
  getDiffLineStat,
  fnv1a32,
  resolveFileDiffPath,
  useDiffThemeName,
} from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import {
  buildDiffReviewComment,
  diffReviewSelectionId,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import type { CompareSurface } from "~/rightPanelStore";
import type { DraftId } from "~/composerDraftStore";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { DiffPanelLoadingState } from "../DiffPanelShell";
import { useDiffWorkerPool, useDiffWorkerPoolReady } from "../DiffWorkerPoolProvider";
import { toggleDiffHeader } from "../diffs/diffHeaderClick";
import { DiffCommentAnnotation } from "../diffs/DiffCommentAnnotation";
import { DiffFileTree } from "../diffs/DiffFileTree";
import { diffFileTreeEntries } from "../diffs/diffFileTree.logic";
import { StyledDiffCodeView } from "../diffs/StyledDiffCodeView";
import { useCodeViewFileReveal } from "../diffs/useCodeViewFileReveal";
import { useHideTestFiles } from "../diffs/useHideTestFiles";
import { FileExplorerPane } from "../files/FileExplorerPane";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestDetailHeaderBody } from "./PullRequestDetailLayout";
import { PullRequestCopyableCode } from "./PullRequestCopyableCode";
import { PullRequestDiffStat, PullRequestMetaLine } from "./pullRequestPresentation";
import { PullRequestDiffUnavailableState } from "./PullRequestDiffUnavailableState";
import { DiffDisplayControls, PULL_REQUEST_FILE_TREE_STORAGE_KEY } from "./DiffDisplayControls";
import { diffModel, REPLACE_FILE_COUNTS_CSS } from "./pullRequestDiffModel";
import { writeHandoffToComposer } from "./usePullRequestActions";

const codebase = SourceControlProviderKind.make("codebase");
type Target = { environmentId: EnvironmentId; input: PullRequestCompareDiffInput };
const withheldReads = Atom.family((key: string) => {
  const [target, paths] = JSON.parse(key) as [Target, string[]];
  return Atom.make((get) =>
    paths.map((path) =>
      get(
        pullRequestEnvironment.compareDiff({
          ...target,
          input: { ...target.input, path },
        }),
      ),
    ),
  );
});

function diffSlice(data: PullRequestCompareDiffResult, cursor: string | null) {
  return { ...data, source: data, cursor, omittedFileStats: data.omittedFileStats ?? [] };
}

function BranchName({ value }: { value: string }) {
  const gt = useGT();
  return (
    <PullRequestCopyableCode
      value={value}
      target={{
        target: "branch name",
        unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
        failureMessage: msg("Failed to copy branch name to the clipboard."),
      }}
      copyLabel={gt`Copy branch name`}
      copiedLabel={gt`Branch name copied`}
    />
  );
}

type ComparePanelProps = {
  surface: CompareSurface;
  environmentId: EnvironmentId;
  composerDraftTarget?: ScopedThreadRef | DraftId;
  onBack?: (() => void) | undefined;
  onClose?: () => void;
};

export function CompareDiffPanel(props: ComparePanelProps) {
  return <ComparePanel key={JSON.stringify([props.environmentId, props.surface.id])} {...props} />;
}

function ComparePanel({
  surface,
  environmentId,
  composerDraftTarget,
  onBack,
  onClose,
}: ComparePanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const { baseRef, headRef, repository, url } = surface;
  const title = baseRef + (surface.straight ? ".." : "...") + headRef;
  const target = {
    environmentId,
    input: {
      projectId: ProjectId.make(surface.projectId),
      repository,
      ...(surface.host && { host: surface.host }),
      baseRef,
      headRef,
      straight: surface.straight ?? false,
    },
  };
  const registry = useContext(RegistryContext);
  const [sliceState, setSliceState] = useState<{
    cursor: string | null;
    slices: ReadonlyArray<ReturnType<typeof diffSlice>>;
  }>({ cursor: null, slices: [] });
  const { cursor } = sliceState;
  const pageAtom = (cursor: string | null) =>
    pullRequestEnvironment.compareDiff({
      ...target,
      input: { ...target.input, ...(cursor !== null && { cursor }) },
    });
  const query = useEnvironmentQuery(pageAtom(cursor), messages);
  const slices =
    query.data && (cursor === null || (query.isSuccess && !query.isPending))
      ? [...sliceState.slices, diffSlice(query.data, cursor)]
      : sliceState.slices;
  const data = slices[0]?.source;
  const nextCursor = slices.at(-1)?.nextCursor ?? null;
  const loadMore = () => {
    if (query.error) return query.refresh();
    if (nextCursor === null || cursor === nextCursor || query.isPending) return;
    registry.refresh(pageAtom(nextCursor));
    setSliceState({ cursor: nextCursor, slices });
  };
  const sentinelRef = (node: HTMLDivElement | null) => {
    if (!node || query.error || query.isPending || cursor === nextCursor) return;
    return observeIntersection(
      node,
      (entry) => {
        if (entry.isIntersecting) loadMore();
      },
      { rootMargin: "240px" },
    );
  };
  const pageButton =
    nextCursor === null ? null : (
      <Button size="xs" variant="outline" disabled={query.isPending} onClick={loadMore}>
        {query.error
          ? gt`Retry`
          : query.isPending
            ? gt`Loading more files...`
            : gt`Load more files`}
      </Button>
    );
  const [paths, setPaths] = useState<string[]>([]);
  const results = useAtomValue(withheldReads(JSON.stringify([target, paths])));
  const readFile = (path: string) =>
    registry.refresh(
      pullRequestEnvironment.compareDiff({ ...target, input: { ...target.input, path } }),
    );
  const loadFile = (path: string) => {
    readFile(path);
    setCollapsed(path, false);
    if (!paths.includes(path)) setPaths([...paths, path]);
  };
  const refresh = () => {
    registry.refresh(pageAtom(null));
    setSliceState({ cursor: null, slices: [] });
    setPaths([]);
    reveal.cancel();
  };
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "URL",
      unavailableMessage: msg("Clipboard API is unavailable."),
      failureMessage: msg("Failed to copy URL."),
    },
  });
  const settings = useClientSettings((settings) => ({
    diffLayout: settings.diffLayout,
    wordWrap: settings.wordWrap,
    ignoreWhitespace: settings.diffIgnoreWhitespace,
    collapsed: settings.diffFilesCollapsed,
  }));
  const [wrapOverride, setWrap] = useState<boolean | null>(null);
  const [whitespaceOverride, setWhitespace] = useState<boolean | null>(null);
  const wordWrap = wrapOverride ?? settings.wordWrap;
  const ignoreWhitespace = whitespaceOverride ?? settings.ignoreWhitespace;
  const [hideTestFiles, setHideTestFiles] = useHideTestFiles();
  const [fileTreeOpen, setFileTreeOpen] = useLocalStorage(
    PULL_REQUEST_FILE_TREE_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const appearance = useRenderedAppearance();
  const theme = useDiffThemeName(appearance);
  const workerPoolReady = useDiffWorkerPoolReady(useDiffWorkerPool());
  const reveal = useCodeViewFileReveal();
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [selection, setSelection] = useState<{ id: string; range: SelectedLineRange } | null>(null);
  const key = surface.id + ":" + ignoreWhitespace;
  const model = diffModel(slices, key, ignoreWhitespace);
  const expandedSlices = results.flatMap((result, index) => {
    const answer = result._tag === "Failure" ? null : AsyncResult.getOrElse(result, () => null);
    return answer ? [diffSlice(answer, paths[index] ?? null)] : [];
  });
  const expanded = diffModel(expandedSlices, key, ignoreWhitespace);
  const omitted = new Map(
    slices.flatMap((slice) => slice.omittedFileStats.map((file) => [file.path, file] as const)),
  );
  const byPath = new Map(model.loadedFiles.map((file) => [resolveFileDiffPath(file), file]));
  for (const file of expanded.loadedFiles) {
    const path = resolveFileDiffPath(file);
    if (!byPath.get(path)?.hunks.length) byPath.set(path, file);
  }
  const allFiles = [...byPath.values()];
  const treeStats = new Map(
    allFiles.map((file) => {
      const path = resolveFileDiffPath(file);
      return [
        path,
        omitted.get(path) ??
          model.sourceFileStats.get(buildFileDiffRenderKey(file)) ??
          getDiffLineStat([file]),
      ] as const;
    }),
  );
  const treeEntries = data?.fileStats
    ? orderDiffFilesForReview(
        data.fileStats.map((stat) => {
          const file = byPath.get(stat.path);
          const change = stat.changeType;
          const status =
            change === "added" || change === "deleted" || change === "renamed"
              ? change
              : "modified";
          return {
            ...stat,
            status,
            additionLines: file?.additionLines ?? [],
            deletionLines: file?.deletionLines ?? [],
          } as const;
        }),
        (entry) => entry.path,
      )
    : diffFileTreeEntries(allFiles, treeStats);
  const visibleEntries = hideTestFiles
    ? treeEntries.filter((entry) => !isTestChangedFile(entry.path))
    : treeEntries;
  const hasTests = treeEntries.some((entry) => isTestChangedFile(entry.path));
  const files = visibleEntries.flatMap(({ path }) => {
    const file = byPath.get(path);
    return file ? [file] : [];
  });
  const hiddenTestFileCount = treeEntries.length - visibleEntries.length;
  const hiddenTestFilesLabel =
    hiddenTestFileCount > 0
      ? gt`${plural(
          { count: hiddenTestFileCount },
          {
            one: part`${{ count: hiddenTestFileCount }} test file hidden`,
            other: part`${{ count: hiddenTestFileCount }} test files hidden`,
          },
        )}`
      : null;
  const [draft, setDraft] = useState<{ fileKey: string; comment: ReviewCommentContext } | null>(
    null,
  );
  const loading = query.isPending || results.some((result) => result.waiting);
  const beginSelection = (
    range: SelectedLineRange | null,
    { item }: { item: CodeViewItem<ReviewCommentContext> },
  ) => {
    if (!range || !composerDraftTarget || loading || item.type !== "diff") return;
    const comment = buildDiffReviewComment({
      id: surface.id + ":" + diffReviewSelectionId(item.id, range),
      sectionId: surface.id,
      sectionTitle: title,
      filePath: resolveFileDiffPath(item.fileDiff),
      fileDiff: item.fileDiff,
      range,
      text: "",
    });
    if (comment) setDraft({ fileKey: item.id, comment });
  };
  const clearSelection = () => {
    setDraft(null);
    setSelection(null);
  };
  const onAddToAgentSelection = (comment: ReviewCommentContext, request: string) => {
    if (!composerDraftTarget || loading) return;
    writeHandoffToComposer(composerDraftTarget, {
      prompt: url + "\n\n" + request,
      reviewComments: [comment],
    });
    clearSelection();
  };
  const items = files.map((fileDiff) => {
    const path = resolveFileDiffPath(fileDiff);
    const collapsed = folds.get(path) ?? settings.collapsed;
    const id = path;
    const comment = draft?.fileKey === id ? draft.comment : null;
    const range = comment?.selection;
    return {
      type: "diff" as const,
      id,
      annotations:
        comment && range
          ? [
              {
                metadata: comment,
                lineNumber: range.end,
                side: range.endSide ?? range.side ?? ("additions" as const),
              },
            ]
          : [],
      fileDiff,
      collapsed,
      version: fnv1a32(buildFileDiffRenderKey(fileDiff) + (comment?.id ?? "") + collapsed),
    };
  });
  const setCollapsed = (path: string, collapsed: boolean) =>
    setFolds((prev) => new Map(prev).set(path, collapsed));
  const allCollapsed = items.length > 0 && items.every((item) => item.collapsed);
  const rawPatches = model.parsedSlices.filter((slice) => slice?.kind === "raw");
  const renderFooter = () =>
    rawPatches.length === 0 && nextCursor === null ? null : (
      <>
        {rawPatches.map((raw) => (
          <div key={raw.text} className="overflow-auto p-4">
            <p>{messages(raw.reason)}</p>
            <pre>{raw.text}</pre>
          </div>
        ))}
        {nextCursor !== null && (
          <div ref={sentinelRef} className="flex justify-center py-2">
            {pageButton}
          </div>
        )}
      </>
    );
  const repositoryUrl =
    surface.repositoryUrl ?? `https://${surface.host ?? "code.byted.org"}/${repository}`;
  const count = data?.changedFiles ?? 0;
  const countLabel = gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`;
  const withheldContent = slices.some((slice) => slice.truncated) || rawPatches.length > 0;
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="grid min-w-0 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 border-b border-border/60">
        <div className="flex h-7 min-w-0 items-center gap-1 pl-4 text-xs text-muted-foreground">
          {onBack && (
            <Button size="icon-micro" variant="ghost-muted" aria-label={gt`Back`} onClick={onBack}>
              <ArrowLeftIcon />
            </Button>
          )}
          <a
            className="truncate font-medium hover:underline"
            href={repositoryUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {repository}
          </a>
          <span aria-hidden>/</span>
          <a
            href={url}
            className="font-medium hover:underline"
            target="_blank"
            rel="noopener noreferrer"
          >
            <T>Compare</T>
          </a>
        </div>
        <div className="mr-4 flex h-7 shrink-0 select-none items-center justify-end gap-1">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Copy URL`}
            onClick={() => copyToClipboard(url)}
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Open on Codebase`}
            render={<a href={url} target="_blank" rel="noopener noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label={gt`Refresh`} onClick={refresh}>
            <RefreshCwIcon />
          </Button>
          {onClose && (
            <Button size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={onClose}>
              <XIcon />
            </Button>
          )}
        </div>
        <PullRequestDetailHeaderBody
          title={<h2 className="break-all text-lg font-semibold">{title}</h2>}
          author={<span>{gt`Codebase compare`}</span>}
          updated={
            <span>{surface.straight ? gt`Direct comparison` : gt`Merge-base comparison`}</span>
          }
          base={<BranchName value={baseRef} />}
          head={<BranchName value={headRef} />}
          files={data ? countLabel : null}
          diffStat={
            data && <PullRequestDiffStat additions={data.additions} deletions={data.deletions} />
          }
        />
      </div>
      <div className="@container flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 text-xs text-muted-foreground">
        <PullRequestMetaLine>
          {data && (
            <span className="flex shrink-0 items-center gap-1.5">
              <span className="tabular-nums">{countLabel}</span>
              {hiddenTestFilesLabel !== null && files.length > 0 ? (
                <span className="hidden items-center gap-1.5 @2xl:flex">
                  <span aria-hidden className="text-muted-foreground/50">
                    ·
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="link"
                    onClick={() => setHideTestFiles(false)}
                  >
                    {hiddenTestFilesLabel}
                  </Button>
                </span>
              ) : null}
            </span>
          )}
          {withheldContent ? (
            <SharedTooltipTrigger
              render={<span className="flex shrink-0 items-center" />}
              label={
                <>
                  <T>
                    The host withheld part of this diff: a binary file, or a change too large to
                    inline.
                  </T>
                </>
              }
              side="bottom"
            >
              <TriangleAlertIcon
                aria-label={gt`Some of this diff was not shown`}
                className="size-3.5 text-warning-foreground"
              />
            </SharedTooltipTrigger>
          ) : null}
        </PullRequestMetaLine>
        <DiffDisplayControls
          diffLayout={settings.diffLayout}
          hasFiles={treeEntries.length > 0}
          hasTests={hasTests}
          ignoreWhitespace={ignoreWhitespace}
          changeIgnoreWhitespace={setWhitespace}
          wordWrap={wordWrap}
          setWordWrapOverride={setWrap}
          fileTreeOpen={fileTreeOpen}
          setFileTreeOpen={setFileTreeOpen}
          hideTestFiles={hideTestFiles}
          setHideTestFiles={setHideTestFiles}
          allFilesCollapsed={allCollapsed}
          toggleAllFiles={() =>
            setFolds(
              new Map(items.map(({ fileDiff }) => [resolveFileDiffPath(fileDiff), !allCollapsed])),
            )
          }
        />
      </div>
      {query.error && cursor === null ? (
        <PullRequestDiffUnavailableState
          error={query.error}
          provider={codebase}
          url={url}
          threadRef={null}
          onRetry={refresh}
        />
      ) : !data ? (
        <DiffPanelLoadingState label={gt`Loading diff...`} />
      ) : items.length === 0 &&
        nextCursor === null &&
        visibleEntries.length === 0 &&
        rawPatches.length === 0 ? (
        hiddenTestFilesLabel !== null ? (
          <div className="flex flex-wrap items-center gap-2 px-4 py-5 text-sm text-muted-foreground">
            <p>{hiddenTestFilesLabel}</p>
            <InlineButton onClick={() => setHideTestFiles(false)}>
              {gt`Show test files`}
            </InlineButton>
          </div>
        ) : (
          <p className="px-4 py-5 text-sm text-muted-foreground">
            {count === 0 ? gt`No file changes.` : gt`No files to display.`}
          </p>
        )
      ) : !workerPoolReady ? (
        <DiffPanelLoadingState label={gt`Loading diff...`} />
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div
            className="relative min-h-0 min-w-0 flex-1"
            onClickCapture={(event) =>
              toggleDiffHeader(event.nativeEvent, (id) => {
                const item = items.find((entry) => entry.id === id);
                if (item) setCollapsed(resolveFileDiffPath(item.fileDiff), !item.collapsed);
              })
            }
            onWheelCapture={reveal.cancel}
            onTouchStartCapture={reveal.cancel}
            onPointerDownCapture={reveal.cancel}
            onKeyDownCapture={reveal.cancel}
          >
            <StyledDiffCodeView<ReviewCommentContext>
              className="@container h-full overflow-auto [scrollbar-gutter:stable]"
              renderCodeViewFooter={renderFooter}
              viewerRef={reveal.attach}
              unsafeCSSExtra={REPLACE_FILE_COUNTS_CSS}
              items={items}
              selectedLines={selection}
              onSelectedLinesChange={setSelection}
              options={{
                diffStyle: settings.diffLayout === "split" ? "split" : "unified",
                overflow: wordWrap ? "wrap" : "scroll",
                theme,
                themeType: appearance,
                preferredHighlighter: PREFERRED_HIGHLIGHTER,
                lineDiffType: "none",
                stickyHeaders: true,
                enableLineSelection: !!composerDraftTarget && !loading,
                enableGutterUtility: !!composerDraftTarget && !loading,
                onLineSelectionEnd: beginSelection,
                onGutterUtilityClick: beginSelection,
                onPostRender: reveal.flush,
                onItemCollapsedChange: (_, item) => {
                  if (item.type === "diff")
                    setCollapsed(resolveFileDiffPath(item.fileDiff), item.collapsed === true);
                },
              }}
              renderAnnotation={(...[annotation]) => (
                <DiffCommentAnnotation
                  key={annotation.metadata.id}
                  environmentId={environmentId}
                  projectId={target.input.projectId}
                  kind="draft"
                  rangeLabel={annotation.metadata.filePath + ":" + annotation.lineNumber}
                  text=""
                  pending={loading}
                  onCancel={clearSelection}
                  submitLabel={gt`Add to agent`}
                  onComment={(request) => onAddToAgentSelection(annotation.metadata, request)}
                />
              )}
              renderHeaderPrefix={(item) =>
                item.type === "diff" && (
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    data-diff-file-key={item.id}
                    aria-expanded={!item.collapsed}
                    aria-label={item.collapsed ? gt`Expand diff` : gt`Collapse diff`}
                    onClick={() =>
                      setCollapsed(resolveFileDiffPath(item.fileDiff), !item.collapsed)
                    }
                  >
                    {item.collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
                  </Button>
                )
              }
              renderHeaderMetadata={(item) => {
                if (item.type !== "diff") return null;
                const path = resolveFileDiffPath(item.fileDiff);
                const stat =
                  omitted.get(path) ??
                  model.sourceFileStats.get(buildFileDiffRenderKey(item.fileDiff)) ??
                  (item.fileDiff.hunks.length === 0
                    ? data.fileStats?.find((file) => file.path === path)
                    : undefined) ??
                  getDiffLineStat([item.fileDiff]);
                const result = results[paths.indexOf(path)];
                return (
                  <span className="flex items-center gap-2">
                    {data.withheldFilesReadable &&
                      omitted.has(path) &&
                      item.fileDiff.hunks.length === 0 && (
                        <Button
                          size="micro"
                          variant="warning-outline"
                          disabled={result?.waiting || result?._tag === "Success"}
                          onClick={() => loadFile(path)}
                        >
                          {result?._tag === "Failure"
                            ? gt`Retry`
                            : result?.waiting
                              ? gt`Loading...`
                              : result?._tag === "Success"
                                ? gt`No text diff for this file.`
                                : gt`Load diff`}
                        </Button>
                      )}
                    <PullRequestDiffStat
                      additions={stat.additions}
                      deletions={stat.deletions}
                      className="font-mono text-2xs"
                    />
                  </span>
                );
              }}
            />
          </div>
          {fileTreeOpen && (
            <FileExplorerPane
              resizable
              storageKey="t3code:diff-file-tree-width"
              defaultWidth={320}
              defaultWidthFraction={0.4}
              minWidth={192}
              resizeLabel={gt`Resize file tree`}
            >
              <DiffFileTree
                ariaLabel={gt`Changed files`}
                entries={visibleEntries}
                footer={pageButton}
                onSelectFile={(path) => {
                  const item = items.find((item) => item.id === path);
                  if (item) setCollapsed(path, false);
                  else loadFile(path);
                  reveal.request(path);
                }}
              />
            </FileExplorerPane>
          )}
        </div>
      )}
    </div>
  );
}
