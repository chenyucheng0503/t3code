import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderCustomIconPicker } from "./ProviderCustomIconPicker";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProviderEnvironmentSection } from "./ProviderEnvironmentSection";

const savedSecret = {
  name: "FAKE_API_KEY",
  value: "",
  sensitive: true,
  valueRedacted: true,
} as const;

describe("ProviderEnvironmentSection saved secrets", () => {
  it("requires a replacement before renaming or unlocking a stored secret", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[savedSecret]} onChange={onChange} />,
    );
    const name = screen.getByRole("textbox", { name: "Environment variable name 1" });
    const value = screen.getByLabelText("Environment variable value 1");
    const lock = screen.getByRole("button", {
      name: "Mark environment variable FAKE_API_KEY as sensitive",
    });

    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();
    await userEvent.fill(value, "unused-draft");
    await userEvent.clear(value);
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();

    await userEvent.fill(value, "fake-replacement");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { ...savedSecret, value: "fake-replacement", valueRedacted: false },
    ]);
    await expect.element(name).toBeEnabled();
    await expect.element(lock).toBeEnabled();
    await userEvent.fill(name, "RENAMED_KEY");
    await userEvent.tab();
    await userEvent.click(
      screen.getByRole("button", { name: "Mark environment variable RENAMED_KEY as sensitive" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "RENAMED_KEY", value: "fake-replacement", sensitive: false, valueRedacted: false },
    ]);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove environment variable RENAMED_KEY" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe("ProviderEnvironmentSection failed saves", () => {
  it("keeps the edit, says it was not saved, and saves it on retry", async () => {
    const saved = { name: "BASE_URL", value: "old", sensitive: false };
    const onChange = vi.fn(async () => false);
    await using screen = await render(
      <ProviderEnvironmentSection environment={[saved]} onChange={onChange} />,
    );
    const status = screen.getByRole("status");

    await userEvent.fill(screen.getByLabelText("Environment variable value 1"), "new");
    await userEvent.keyboard("{Enter}");
    await expect.element(status).toHaveTextContent("Not saved");
    await expect.element(screen.getByLabelText("Environment variable value 1")).toHaveValue("new");

    onChange.mockResolvedValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onChange).toHaveBeenLastCalledWith([{ ...saved, value: "new", valueRedacted: false }]);
    await expect.element(status).toHaveTextContent("Saved");
  });
});

describe("ProviderEnvironmentSection external settings writes", () => {
  it("does not duplicate a redacted published row on the sibling reseed", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[]} onChange={onChange} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add variable" }));
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Environment variable name 1" }),
      "STORE_ME",
    );
    await userEvent.fill(screen.getByLabelText("Environment variable value 1"), "fake-secret");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "STORE_ME", value: "fake-secret", sensitive: true, valueRedacted: false },
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Add variable" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "Environment variable name 2" }),
      "UNPUBLISHED_ONE",
    );

    // The stored secret comes back redacted, so the rows reseed without matching the echo.
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[{ name: "STORE_ME", value: "", sensitive: true, valueRedacted: true }]}
        onChange={onChange}
      />,
    );

    await expect
      .element(screen.getByRole("textbox", { name: "Environment variable name 1" }))
      .toHaveValue("STORE_ME");
    await expect
      .element(screen.getByRole("textbox", { name: "Environment variable name 2" }))
      .toHaveValue("UNPUBLISHED_ONE");
  });

  it("keeps a half-typed value in its row when a variable above it is removed elsewhere", async () => {
    const onChange = vi.fn();
    const environment = [
      { name: "ALPHA", value: "1", sensitive: false },
      { name: "BETA", value: "2", sensitive: false },
      { name: "GAMMA", value: "3", sensitive: false },
    ];
    await using screen = await render(
      <ProviderEnvironmentSection environment={environment} onChange={onChange} />,
    );

    await userEvent.type(screen.getByLabelText("Environment variable value 2"), "X");
    await screen.rerender(
      <ProviderEnvironmentSection environment={environment.slice(1)} onChange={onChange} />,
    );

    const beta = screen.getByLabelText("Environment variable value 1");
    await expect.element(beta).toHaveValue("2X");
    await expect.element(beta).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "BETA", value: "2X", sensitive: false, valueRedacted: false },
      { name: "GAMMA", value: "3", sensitive: false },
    ]);
  });

  it("does not hand a half-typed value to a variable another tab renamed to its old name", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection
        environment={[
          { name: "ALPHA", value: "1", sensitive: false },
          { name: "BETA", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await userEvent.fill(
      screen.getByRole("textbox", { name: "Environment variable name 1" }),
      "GAMMA",
    );
    await userEvent.keyboard("{Enter}");
    await userEvent.type(screen.getByLabelText("Environment variable value 1"), "X");
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[
          { name: "GAMMA", value: "1", sensitive: false },
          { name: "ALPHA", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await expect.element(screen.getByLabelText("Environment variable value 1")).toHaveValue("1X");
    await expect.element(screen.getByLabelText("Environment variable value 2")).toHaveValue("2");
  });

  it("keeps a half-typed value on its own duplicate when another tab edits the first", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection
        environment={[
          { name: "DUP", value: "1", sensitive: false },
          { name: "DUP", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await userEvent.type(screen.getByLabelText("Environment variable value 2"), "X");
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[
          { name: "DUP", value: "2", sensitive: false },
          { name: "DUP", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "DUP", value: "2", sensitive: false },
      { name: "DUP", value: "2X", sensitive: false, valueRedacted: false },
    ]);
  });
});

describe("Provider custom icons", () => {
  it("shows the custom image and restores the driver logo on error", async () => {
    const src = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
    await using screen = await render(
      <ProviderInstanceIcon
        driverKind={ProviderDriverKind.make("codex")}
        displayName="Codex"
        customIcon={src}
      />,
    );
    const image = screen.container.querySelector("img")!;
    expect(image.getAttribute("src")).toBe(src);
    image.dispatchEvent(new Event("error"));
    await vi.waitFor(() => {
      expect(screen.container.querySelector("img")).toBeNull();
      expect(screen.container.querySelector("svg")).not.toBeNull();
    });
  });

  it("preserves UTF-8 SVG uploads and scales pasted transparent images", async () => {
    const onCommit = vi.fn();
    await using screen = await render(
      <ProviderCustomIconPicker
        preview={null}
        value={undefined}
        onCommit={onCommit}
        readOnly={false}
      />,
    );
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>图标</text></svg>';
    const file = new File([svg], "icon.svg", { type: "image/svg+xml" });
    await userEvent.upload(
      screen.container.querySelector<HTMLInputElement>('input[type="file"]')!,
      file,
    );
    await vi.waitFor(() => expect(onCommit).toHaveBeenCalledOnce());
    expect(await (await fetch(onCommit.mock.calls[0]![0])).text()).toBe(svg);
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 160;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], "icon.png", { type: blob.type }));
    await screen.getByRole("button", { name: "URL / SVG" }).click();
    const input = page.getByRole("textbox", { name: "Icon URL or SVG" });
    await expect.element(input).toBeVisible();
    input
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await vi.waitFor(() => expect(onCommit).toHaveBeenCalledTimes(2));
    const image = await createImageBitmap(await (await fetch(onCommit.mock.calls[1]![0])).blob());
    expect([image.width, image.height]).toEqual([128, 64]);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    expect(context.getImageData(0, 0, 1, 1).data[3]).toBe(0);
    image.close();
  });

  it("validates pasted values, applies URLs and SVG and clears the override", async () => {
    const onCommit = vi.fn();
    const url = "https://example.test/icon.png";
    await using screen = await render(
      <ProviderCustomIconPicker preview={null} value={url} onCommit={onCommit} readOnly={false} />,
    );
    const trigger = screen.getByRole("button", { name: "URL / SVG" });
    const input = page.getByRole("textbox", { name: "Icon URL or SVG" });
    const apply = page.getByRole("button", { name: "Apply" });
    await trigger.click();
    await input.fill("javascript:alert(1)");
    await apply.click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(onCommit).not.toHaveBeenCalled();
    await input.fill(url);
    await apply.click();
    expect(onCommit).toHaveBeenLastCalledWith(url);
    await trigger.click();
    await input.fill("<svg></svg>");
    await apply.click();
    expect(onCommit).toHaveBeenLastCalledWith(
      "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E",
    );
    await screen.getByRole("button", { name: "Reset" }).click();
    expect(onCommit).toHaveBeenLastCalledWith(undefined);
  });
});
