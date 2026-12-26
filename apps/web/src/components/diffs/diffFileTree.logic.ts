import type { FileDiffMetadata } from "@pierre/diffs";
import type {
  FileTreeBatchOperation,
  FileTreeIconConfig,
  FileTreeSortComparator,
  GitStatus,
} from "@pierre/trees";

import { resolveFileDiffPath } from "~/lib/diffRendering";
import { basenameOfPath, resolvePierreIconForEntry, T3_PIERRE_ICONS } from "~/pierre-icons";

export interface DiffFileTreeLineStat {
  readonly additions: number;
  readonly deletions: number;
}

export interface DiffFileTreeEntry {
  readonly path: string;
  readonly status: GitStatus;
  readonly additions?: number;
  readonly deletions?: number;
}

function toGitStatus(file: FileDiffMetadata): GitStatus {
  switch (file.type) {
    case "new":
      return "added";
    case "deleted":
      return "deleted";
    case "rename-pure":
    case "rename-changed":
      return "renamed";
    case "change":
      return "modified";
  }
}

function fileDiffLineCounts(file: FileDiffMetadata): DiffFileTreeLineStat | null {
  if (!Array.isArray(file.hunks) || file.hunks.length === 0) return null;
  let additions = 0;
  let deletions = 0;
  for (const hunk of file.hunks) {
    additions += hunk.additionLines;
    deletions += hunk.deletionLines;
  }
  return { additions, deletions };
}

export function diffFileTreeEntries(
  files: ReadonlyArray<FileDiffMetadata>,
  fallbackStatsByPath?: ReadonlyMap<string, DiffFileTreeLineStat>,
): ReadonlyArray<DiffFileTreeEntry> {
  const entriesByPath = new Map<
    string,
    { status: GitStatus; additions?: number; deletions?: number }
  >();
  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const status = toGitStatus(file);
    const counts = fileDiffLineCounts(file) ?? fallbackStatsByPath?.get(path) ?? null;
    const previous = entriesByPath.get(path);
    if (previous === undefined) {
      entriesByPath.set(
        path,
        counts === null
          ? { status }
          : { status, additions: counts.additions, deletions: counts.deletions },
      );
      continue;
    }
    const nextStatus = previous.status === status ? status : "modified";
    if (counts === null) {
      entriesByPath.set(path, { ...previous, status: nextStatus });
    } else {
      entriesByPath.set(path, {
        status: nextStatus,
        additions: (previous.additions ?? 0) + counts.additions,
        deletions: (previous.deletions ?? 0) + counts.deletions,
      });
    }
  }
  return [...entriesByPath].map(([path, entry]) => ({
    path,
    status: entry.status,
    ...(entry.additions !== undefined ? { additions: entry.additions } : {}),
    ...(entry.deletions !== undefined ? { deletions: entry.deletions } : {}),
  }));
}

// Pierre cannot store a file and a directory at the same path. Give only those
// files an invisible suffix, keeping real paths at the diff/viewer boundary.
export function diffFileTreeModel(paths: ReadonlyArray<string>) {
  const directoryPaths = collectDirectoryPaths(paths);
  const directories = new Set(directoryPaths);
  let occupiedNames: Set<string> | undefined;
  const selectionByModelPath = new Map<string, string>();
  const modelBySelectionPath = new Map<string, string>();
  const byFileName: FileTreeIconConfig["byFileName"] = { ...T3_PIERRE_ICONS.byFileName };
  const modelPaths = paths.map((path) => {
    if (!directories.has(`${path}/`)) return path;
    // Icon overrides match basenames case-insensitively, so aliases must also avoid
    // real names in other directories, including names that already contain the suffix.
    occupiedNames ??= new Set(paths.flatMap((part) => part.toLowerCase().split("/")));
    let modelPath = path;
    do {
      modelPath += "\u200b";
    } while (occupiedNames.has(basenameOfPath(modelPath).toLowerCase()));
    occupiedNames.add(basenameOfPath(modelPath).toLowerCase());
    selectionByModelPath.set(modelPath, path);
    modelBySelectionPath.set(path, modelPath);
    const icon = resolvePierreIconForEntry(path, "file");
    if (icon !== null) byFileName[basenameOfPath(modelPath)] = icon;
    return modelPath;
  });
  return {
    directoryPaths,
    paths: modelBySelectionPath.size === 0 ? paths : modelPaths,
    selectionPath: (modelPath: string) => selectionByModelPath.get(modelPath) ?? modelPath,
    modelPath: (path: string) => modelBySelectionPath.get(path) ?? path,
    icons: modelBySelectionPath.size === 0 ? T3_PIERRE_ICONS : { ...T3_PIERRE_ICONS, byFileName },
  };
}

export function collectDirectoryPaths(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const directories = new Set<string>();
  for (const path of paths) {
    const lastSlash = path.lastIndexOf("/");
    if (lastSlash === -1) continue;
    const parent = path.slice(0, lastSlash + 1);
    if (directories.has(parent)) continue;
    for (let slash = path.indexOf("/"); slash !== lastSlash; slash = path.indexOf("/", slash + 1)) {
      directories.add(path.slice(0, slash + 1));
    }
    directories.add(parent);
  }
  return [...directories];
}

/** Where each file, and each directory (with a trailing slash), first appears in `paths`. */
export function diffFileTreePositions(paths: ReadonlyArray<string>): ReadonlyMap<string, number> {
  const positions = new Map<string, number>();
  paths.forEach((path, index) => {
    positions.set(path, index);
    let directory = "";
    for (const segment of path.split("/").slice(0, -1)) {
      directory += `${segment}/`;
      if (!positions.has(directory)) positions.set(directory, index);
    }
  });
  return positions;
}

export function compareDiffFileTreeEntries(
  getPositions: () => ReadonlyMap<string, number>,
): FileTreeSortComparator {
  return (left, right) => {
    const positions = getPositions();
    return (
      (positions.get(left.path) ?? Number.MAX_SAFE_INTEGER) -
        (positions.get(right.path) ?? Number.MAX_SAFE_INTEGER) ||
      left.depth - right.depth ||
      left.path.localeCompare(right.path)
    );
  };
}

function withDepth(path: string) {
  return { path, depth: path.split("/").filter(Boolean).length };
}

export function buildDiffFileTreeUpdates(
  previousPaths: ReadonlyArray<string>,
  nextPaths: ReadonlyArray<string>,
): FileTreeBatchOperation[] {
  const previousDirectories = new Set(collectDirectoryPaths(previousPaths));
  const nextDirectories = new Set(collectDirectoryPaths(nextPaths));
  const previous = new Set(previousPaths);
  const next = new Set(nextPaths);
  const updates: FileTreeBatchOperation[] = [];

  for (const path of previousPaths) {
    if (!next.has(path)) updates.push({ type: "remove", path });
  }
  const removedDirectories = [...previousDirectories]
    .filter((directory) => !nextDirectories.has(directory))
    .map(withDepth)
    .sort((left, right) => right.depth - left.depth);
  for (const { path: directory } of removedDirectories) {
    updates.push({ type: "remove", path: directory, recursive: true });
  }

  const addedDirectories = [...nextDirectories]
    .filter((directory) => !previousDirectories.has(directory))
    .map(withDepth)
    .sort((left, right) => left.depth - right.depth);
  for (const { path: directory } of addedDirectories)
    updates.push({ type: "add", path: directory });
  for (const path of nextPaths) {
    if (!previous.has(path)) updates.push({ type: "add", path });
  }

  return updates;
}
