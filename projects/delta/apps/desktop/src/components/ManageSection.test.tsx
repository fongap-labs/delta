import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@delta/i18n/I18nContext";
import { ManageSection } from "./ManageSection";

vi.mock("./ExtensionsSection", () => ({
  ExtensionsSection: () => <div data-testid="extensions-surface" />,
}));
vi.mock("./ExperienceSection", () => ({
  ExperienceSection: () => <div data-testid="experience-surface" />,
}));

const renderView = (surface: "extensions" | "experience" = "extensions") => {
  const onSurfaceChange = vi.fn();
  const view = render(
    <I18nProvider locale="en-US">
      <ManageSection surface={surface} onSurfaceChange={onSurfaceChange} />
    </I18nProvider>,
  );
  return { ...view, onSurfaceChange };
};

afterEach(cleanup);

describe("ManageSection", () => {
  it("shows the selected surface only", () => {
    renderView();
    expect(screen.getByTestId("extensions-surface")).toBeTruthy();
    expect(screen.queryByTestId("experience-surface")).toBeNull();
  });

  it("reports a tab change instead of switching itself", () => {
    const { onSurfaceChange, rerender } = renderView();
    fireEvent.click(screen.getByTestId("manage-tab-experience"));
    expect(onSurfaceChange).toHaveBeenCalledWith("experience");
    rerender(
      <I18nProvider locale="en-US">
        <ManageSection surface="experience" onSurfaceChange={onSurfaceChange} />
      </I18nProvider>,
    );
    expect(screen.getByTestId("experience-surface")).toBeTruthy();
    expect(screen.queryByTestId("extensions-surface")).toBeNull();
  });
});
