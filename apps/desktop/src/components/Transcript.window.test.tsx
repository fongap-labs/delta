import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@delta/i18n/I18nContext";
import type { Item } from "../types";
import { TRANSCRIPT_RENDER_WINDOW, Transcript } from "./Transcript";

const answers = (count: number): Item[] =>
  Array.from({ length: count }, (_, index) => ({
    kind: "assistant" as const,
    text: `answer ${index}`,
  }));

const renderTranscript = (items: Item[]) =>
  render(
    <I18nProvider locale="en-US">
      <Transcript items={items} onApprove={() => {}} />
    </I18nProvider>,
  );

afterEach(cleanup);

describe("Transcript long-session window", () => {
  it("renders a short transcript in full", () => {
    const { container } = renderTranscript(answers(10));
    expect(container.querySelectorAll(".bubble-assistant")).toHaveLength(10);
    expect(screen.queryByTestId("transcript-show-earlier")).toBeNull();
  });

  it("renders only the newest window and expands older blocks on request", () => {
    const total = TRANSCRIPT_RENDER_WINDOW + 40;
    const { container } = renderTranscript(answers(total));
    expect(container.querySelectorAll(".bubble-assistant")).toHaveLength(
      TRANSCRIPT_RENDER_WINDOW,
    );
    // The newest content is always inside the window.
    expect(container.textContent).toContain(`answer ${total - 1}`);
    expect(container.textContent).not.toContain("answer 0");
    fireEvent.click(screen.getByTestId("transcript-show-earlier"));
    expect(container.querySelectorAll(".bubble-assistant")).toHaveLength(total);
    expect(screen.queryByTestId("transcript-show-earlier")).toBeNull();
  });
});
