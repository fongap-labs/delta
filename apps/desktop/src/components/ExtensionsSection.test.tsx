import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@delta/i18n/I18nContext";
import type { InstalledExtension } from "../api";

const api = vi.hoisted(() => ({
  getExtensions: vi.fn(),
  setExtensionEnabled: vi.fn(),
  uninstallExtension: vi.fn(),
  rollbackExtension: vi.fn(),
  installExtension: vi.fn(),
  updateExtension: vi.fn(),
  configureExtension: vi.fn(),
}));
vi.mock("../api", () => api);

import { ExtensionsSection } from "./ExtensionsSection";

const row = (over: Partial<InstalledExtension> = {}): InstalledExtension => ({
  source: "suite",
  state: "installed",
  abi: 2,
  generation: 1,
  has_backup: false,
  on_disk: true,
  ...over,
});

const renderView = () =>
  render(
    <I18nProvider locale="en-US">
      <ExtensionsSection />
    </I18nProvider>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExtensionsSection", () => {
  it("lists installed extensions with their state", async () => {
    api.getExtensions.mockResolvedValue([
      row(),
      row({ source: "paused", state: "disabled" }),
    ]);
    renderView();
    expect(await screen.findAllByTestId("extension-row")).toHaveLength(2);
    expect(screen.getAllByTestId("extension-state")[1].textContent).toBe("disabled");
  });

  it("mounts an extension's declarative UI contributions", async () => {
    api.getExtensions.mockResolvedValue([
      row({ ui: [{ slot: "settings_section", title: "Panel", content: "hello" }] }),
    ]);
    renderView();
    await screen.findByTestId("extension-row");
    expect(screen.getByTestId("extension-ui")).toBeTruthy();
    expect(screen.getByText("Panel")).toBeTruthy();
    expect(screen.getByText("hello")).toBeTruthy();
  });

  it("toggles an extension and refreshes the list", async () => {
    api.getExtensions.mockResolvedValue([row()]);
    api.setExtensionEnabled.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("extension-row");
    fireEvent.click(screen.getByRole("button", { name: "Disable" }));
    await waitFor(() =>
      expect(api.setExtensionEnabled).toHaveBeenCalledWith("suite", false),
    );
    expect(api.getExtensions).toHaveBeenCalledTimes(2);
  });

  it("offers rollback only through the action, when a point exists", async () => {
    api.getExtensions.mockResolvedValue([row({ has_backup: true })]);
    api.rollbackExtension.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("extension-row");
    fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(api.rollbackExtension).toHaveBeenCalledWith("suite"));
  });

  it("updates an installed extension from a reviewed folder", async () => {
    api.getExtensions.mockResolvedValue([row()]);
    api.updateExtension.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("extension-row");
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "absolute folder path of the new version" }),
      { target: { value: " C:\\next " } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Update now" }));
    await waitFor(() =>
      expect(api.updateExtension).toHaveBeenCalledWith("suite", "C:\\next"),
    );
    expect(api.getExtensions).toHaveBeenCalledTimes(2);
  });

  it("asks before uninstalling", async () => {
    api.getExtensions.mockResolvedValue([row()]);
    api.uninstallExtension.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("extension-row");
    fireEvent.click(screen.getByRole("button", { name: "Uninstall" }));
    expect(api.uninstallExtension).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm uninstall" }));
    await waitFor(() => expect(api.uninstallExtension).toHaveBeenCalledWith("suite"));
  });

  it("installs only with a source and a payload path", async () => {
    api.getExtensions.mockResolvedValue([]);
    api.installExtension.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("extensions-empty");
    const fields = screen.getAllByRole("textbox");
    fireEvent.change(fields[0], { target: { value: " suite " } });
    fireEvent.change(fields[1], { target: { value: " C:\\payload " } });
    fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() =>
      expect(api.installExtension).toHaveBeenCalledWith("suite", "C:\\payload"),
    );
  });

  it("edits configuration as JSON and refuses a non-object", async () => {
    api.getExtensions.mockResolvedValue([row({ config: { theme: "compact" } })]);
    api.configureExtension.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("extension-row");
    fireEvent.click(screen.getByRole("button", { name: "Configure" }));
    const editor = screen.getByRole("textbox", { name: "configuration JSON" });
    expect((editor as HTMLTextAreaElement).value).toContain("compact");

    fireEvent.change(editor, { target: { value: "[1,2]" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByTestId("extension-config-error").textContent).toContain(
      "JSON object",
    );
    expect(api.configureExtension).not.toHaveBeenCalled();

    fireEvent.change(editor, { target: { value: '{"theme":"wide"}' } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.configureExtension).toHaveBeenCalledWith("suite", { theme: "wide" }),
    );
  });

  it("shows an authority error instead of an empty success", async () => {
    api.getExtensions.mockRejectedValue(new Error("authority is corrupt"));
    renderView();
    expect((await screen.findByTestId("extensions-error")).textContent).toContain(
      "authority is corrupt",
    );
  });
});
