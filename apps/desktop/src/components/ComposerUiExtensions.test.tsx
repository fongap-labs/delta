import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ComposerUiExtensions } from "./ComposerUiExtensions";

afterEach(cleanup);

describe("ComposerUiExtensions", () => {
  it("renders nothing without contributions", () => {
    render(<ComposerUiExtensions panels={[]} />);
    expect(screen.queryByTestId("composer-ui-extensions")).toBeNull();
  });

  it("mounts an extension's declarative content", () => {
    render(
      <ComposerUiExtensions
        panels={[
          { source: "suite", slot: "composer_action", title: "Quick note", content: "hello" },
        ]}
      />,
    );
    expect(screen.getByTestId("composer-ui-extension")).toBeTruthy();
    expect(screen.getByText("Quick note")).toBeTruthy();
    expect(screen.getByText("hello")).toBeTruthy();
  });
});
