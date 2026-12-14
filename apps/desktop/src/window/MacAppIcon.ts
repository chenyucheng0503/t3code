// oxlint-disable effecttsgo/node-builtin-import -- Native macOS boundary for Finder's custom file icon API.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { app, dialog, nativeImage, type MenuItemConstructorOptions } from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);

// NSWorkspace stores the same per-file override as Finder's Get Info panel.
// Pass the selected path as an argument; it is never interpolated into the script.
const setFinderIcon = `
ObjC.import("AppKit");
function run([bundle, file]) {
  const icon = file ? $.NSImage.alloc.initWithContentsOfFile(file) : $();
  if (file && (icon.isNil() || !icon.isValid)) throw new Error("Invalid image");
  if (!$.NSWorkspace.sharedWorkspace.setIconForFileOptions(icon, bundle, 0))
    throw new Error("macOS could not change the application icon");
}`;

let busy = false;

export function macAppIconMenuItem(resources: string): MenuItemConstructorOptions {
  const change = async (reset: boolean) => {
    if (busy) return;
    busy = true;
    try {
      let file: string | undefined;
      if (!reset) {
        const result = await dialog.showOpenDialog({
          title: m(msg("Choose App Icon")),
          properties: ["openFile"],
          filters: [{ name: "PNG, JPEG", extensions: ["png", "jpg", "jpeg"] }],
        });
        file = result.filePaths[0];
        if (result.canceled || !file) return;
      }
      const bundle = NodePath.resolve(resources, "../..");
      const icon = nativeImage.createFromPath(file ?? NodePath.resolve(resources, "icon.png"));
      if (icon.isEmpty()) throw new Error(m(msg("Could not read this image.")));
      await run("/usr/bin/osascript", [
        "-l",
        "JavaScript",
        "-e",
        setFinderIcon,
        bundle,
        ...(file ? [file] : []),
      ]);
      app.dock?.setIcon(icon);
    } catch (error) {
      dialog.showErrorBox(m(msg("Could not change the app icon.")), String(error));
    } finally {
      busy = false;
    }
  };
  return {
    label: m(msg("App Icon")),
    submenu: [
      { label: m(msg("Choose App Icon")), click: () => void change(false) },
      { label: m(msg("Restore Default Icon")), click: () => void change(true) },
    ],
  };
}
