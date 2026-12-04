import { T, useGT } from "gt-react";
import {
  Columns2Icon,
  FlaskConicalOffIcon,
  FolderTreeIcon,
  PilcrowIcon,
  Rows3Icon,
  Settings2Icon,
  TextWrapIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
} from "lucide-react";
import { updateClientSettings } from "~/hooks/useSettings";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const PULL_REQUEST_FILE_TREE_STORAGE_KEY = "t3code.pullRequestFileTreeOpen";

export function DiffDisplayControls({
  diffLayout,
  ignoreWhitespace,
  changeIgnoreWhitespace,
  wordWrap,
  setWordWrapOverride,
  hasFiles,
  hasTests,
  allFilesCollapsed,
  toggleAllFiles,
  hideTestFiles,
  setHideTestFiles,
  fileTreeOpen,
  setFileTreeOpen,
}: {
  diffLayout: "split" | "stacked";
  ignoreWhitespace: boolean;
  changeIgnoreWhitespace: (value: boolean) => void;
  wordWrap: boolean;
  setWordWrapOverride: (value: boolean) => void;
  hasFiles: boolean;
  hasTests: boolean;
  allFilesCollapsed: boolean;
  toggleAllFiles: () => void;
  hideTestFiles: boolean;
  setHideTestFiles: (value: boolean) => void;
  fileTreeOpen: boolean;
  setFileTreeOpen: (value: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center gap-1">
      <DropdownMenu>
        <SharedTooltipTrigger
          render={
            <DropdownMenuTrigger
              render={<Button size="icon-sm" variant="ghost" />}
              className="@lg:hidden"
              aria-label={gt`Diff options`}
            />
          }
          label={
            <>
              <T>Diff options</T>
            </>
          }
        >
          <Settings2Icon className="size-3.5" />
        </SharedTooltipTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuCheckboxItem
            checked={ignoreWhitespace}
            onCheckedChange={(checked) => changeIgnoreWhitespace(checked)}
          >
            <T>Hide whitespace changes</T>
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={wordWrap}
            onCheckedChange={(checked) => setWordWrapOverride(checked)}
          >
            <T>Wrap lines</T>
          </DropdownMenuCheckboxItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            value={diffLayout}
            onValueChange={(value) => {
              if (value === "stacked" || value === "split") {
                updateClientSettings({ diffLayout: value });
              }
            }}
          >
            <DropdownMenuRadioItem value="stacked" closeOnClick>
              <T context="diff layout">Stacked</T>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="split" closeOnClick>
              <T context="diff layout">Split</T>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="hidden items-center gap-1 @lg:flex">
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={
                ignoreWhitespace ? gt`Show whitespace changes` : gt`Hide whitespace changes`
              }
              variant="ghost"
              size="sm"
              pressed={ignoreWhitespace}
              onPressedChange={(pressed) => changeIgnoreWhitespace(Boolean(pressed))}
            />
          }
          label={ignoreWhitespace ? gt`Show whitespace changes` : gt`Hide whitespace changes`}
        >
          <PilcrowIcon className="size-3.5" />
        </SharedTooltipTrigger>
        <ToggleGroup
          aria-label={gt`Diff layout`}
          className="shrink-0"
          variant="segmented"
          value={[diffLayout]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "stacked" || next === "split") {
              updateClientSettings({ diffLayout: next });
            }
          }}
        >
          <Toggle aria-label={gt`Stacked diff view`} value="stacked">
            <Rows3Icon className="size-3.5" />
          </Toggle>
          <Toggle aria-label={gt`Split diff view`} value="split">
            <Columns2Icon className="size-3.5" />
          </Toggle>
        </ToggleGroup>
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={wordWrap ? gt`Disable diff line wrapping` : gt`Enable diff line wrapping`}
              variant="ghost"
              size="sm"
              pressed={wordWrap}
              onPressedChange={(pressed) => {
                setWordWrapOverride(Boolean(pressed));
              }}
            />
          }
          label={wordWrap ? gt`Disable line wrapping` : gt`Enable line wrapping`}
        >
          <TextWrapIcon className="size-3.5" />
        </SharedTooltipTrigger>
      </div>
      {hasFiles ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={allFilesCollapsed ? gt`Expand all files` : gt`Collapse all files`}
              onClick={toggleAllFiles}
            />
          }
          label={allFilesCollapsed ? gt`Expand all files` : gt`Collapse all files`}
        >
          {allFilesCollapsed ? (
            <ChevronsUpDownIcon className="size-3.5" />
          ) : (
            <ChevronsDownUpIcon className="size-3.5" />
          )}
        </SharedTooltipTrigger>
      ) : null}
      {hasTests ? (
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={gt`Hide test files`}
              variant="ghost"
              size="sm"
              pressed={hideTestFiles}
              onPressedChange={(pressed) => setHideTestFiles(Boolean(pressed))}
            />
          }
          label={hideTestFiles ? gt`Show test files` : gt`Hide test files`}
        >
          <FlaskConicalOffIcon className="size-3.5" />
        </SharedTooltipTrigger>
      ) : null}
      {hasFiles ? (
        <SharedTooltipTrigger
          render={
            <Toggle
              aria-label={fileTreeOpen ? gt`Hide file tree` : gt`Show file tree`}
              variant="ghost"
              size="sm"
              pressed={fileTreeOpen}
              onPressedChange={(pressed) => setFileTreeOpen(Boolean(pressed))}
            />
          }
          label={fileTreeOpen ? gt`Hide file tree` : gt`Show file tree`}
        >
          <FolderTreeIcon className="size-3.5" />
        </SharedTooltipTrigger>
      ) : null}
    </div>
  );
}
