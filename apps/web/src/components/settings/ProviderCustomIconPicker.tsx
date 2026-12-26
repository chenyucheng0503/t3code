import { PROVIDER_CUSTOM_ICON_MAX_CHARS } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { type ReactNode, useRef, useState } from "react";
import { normalizeProviderCustomIcon } from "../../providerInstances";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";

async function readIcon(file: File): Promise<string | undefined> {
  if (file.type === "image/svg+xml" || /\.svg$/iu.test(file.name)) {
    if (file.size > PROVIDER_CUSTOM_ICON_MAX_CHARS) return undefined;
    const svg = (await file.text()).trim();
    if (!/<svg\b/iu.test(svg) || !/<\/svg>/iu.test(svg)) return undefined;
    const bytes = new TextEncoder().encode(svg);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8_192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8_192));
    }
    return normalizeProviderCustomIcon("data:image/svg+xml;base64," + btoa(binary));
  }
  if (
    !/^image\/(png|webp|jpeg|gif)$/iu.test(file.type) &&
    !/\.(png|webp|jpe?g|gif)$/iu.test(file.name)
  )
    return undefined;
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 128 / image.width, 128 / image.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return (
      normalizeProviderCustomIcon(canvas.toDataURL("image/png")) ??
      normalizeProviderCustomIcon(canvas.toDataURL("image/webp", 0.9))
    );
  } finally {
    image.close();
  }
}

export function ProviderCustomIconPicker({
  value,
  preview,
  onCommit,
  readOnly,
}: {
  readonly value: string | undefined;
  readonly preview: ReactNode;
  readonly onCommit: (value: string | undefined) => void;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [uploading, setUploading] = useState(false);
  const disabled = readOnly || uploading;
  const upload = async (file: File) => {
    if (disabled) return;
    setUploading(true);
    const src = await readIcon(file).catch(() => undefined);
    setUploading(false);
    if (!src) {
      toastManager.add({
        type: "error",
        title: gt`Could not load icon`,
        description: gt`Choose a smaller, valid SVG, PNG, WebP, JPEG or GIF image.`,
      });
      return;
    }
    onCommit(src);
    setOpen(false);
  };
  return (
    <div inert={readOnly} className="flex flex-wrap items-center justify-end gap-2">
      {preview}
      <input
        hidden
        ref={fileInput}
        type="file"
        disabled={disabled}
        accept=".svg,.png,.webp,.jpg,.jpeg,.gif,image/svg+xml,image/png,image/webp,image/jpeg,image/gif"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void upload(file);
        }}
      />
      <Button
        type="button"
        size="compact"
        variant="outline"
        disabled={disabled}
        onClick={() => fileInput.current?.click()}
      >
        <T>Upload image</T>
      </Button>
      <Popover
        open={open && !readOnly}
        onOpenChange={(next) => {
          if (next) {
            setDraft(value ?? "");
            setInvalid(false);
          }
          setOpen(next);
        }}
      >
        <PopoverTrigger
          render={
            <Button type="button" size="compact" variant="outline" disabled={disabled}>
              <T>URL / SVG</T>
            </Button>
          }
        />
        <PopoverPopup align="end" padding="compact">
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled) return;
              const src = normalizeProviderCustomIcon(draft);
              if (!src) {
                setInvalid(true);
                return;
              }
              onCommit(src);
              setOpen(false);
            }}
          >
            <Input
              nativeInput
              size="sm"
              aria-label={gt`Icon URL or SVG`}
              placeholder={gt`Paste an image, URL or SVG`}
              aria-invalid={invalid}
              disabled={disabled}
              spellCheck={false}
              value={draft}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setInvalid(false);
              }}
              onPaste={(event) => {
                const file = event.clipboardData.files[0];
                if (!file) return;
                event.preventDefault();
                void upload(file);
              }}
            />
            {invalid ? (
              <p role="alert" className="text-xs text-destructive">
                <T>Enter an HTTPS URL, an image data URL or SVG markup within 65,536 characters.</T>
              </p>
            ) : null}
            <Button type="submit" size="compact" disabled={disabled}>
              <T>Apply</T>
            </Button>
          </form>
        </PopoverPopup>
      </Popover>
      {value ? (
        <Button
          type="button"
          size="compact"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() => onCommit(undefined)}
        >
          <T>Reset</T>
        </Button>
      ) : null}
    </div>
  );
}
