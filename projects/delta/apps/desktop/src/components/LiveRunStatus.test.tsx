import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nProvider } from "@delta/i18n/I18nContext";
import { LiveRunStatus, WaitingForAgent } from "./LiveRunStatus";

const wrap = (view: ReactNode) => <I18nProvider locale="en-US">{view}</I18nProvider>;
afterEach(cleanup);

describe("LiveRunStatus", () => {
  it("prefers the user decision over a retry or step", () => {
    render(
      wrap(
        <LiveRunStatus
          startedAt={Date.now()}
          retry={{ attempt: 2, max: 3 }}
          isAwaitingUser
          isStopping
          step={{ label: "Read file" }}
        />,
      ),
    );
    const status = screen.getByTestId("live-run-status");
    expect(status.dataset.runState).toBe("awaiting");
    expect(status.textContent).toContain("Waiting for your decision");
  });

  it("shows a retry with its attempt count", () => {
    render(
      wrap(
        <LiveRunStatus startedAt={null} retry={{ attempt: 2, max: 3 }} isAwaitingUser={false} isStopping={false} step={null} />,
      ),
    );
    expect(screen.getByTestId("live-run-status").textContent).toContain("2/3");
  });

  it("shows the current step, then the stopping state", () => {
    const { rerender } = render(
      wrap(<LiveRunStatus startedAt={null} retry={null} isAwaitingUser={false} isStopping={false} step={{ label: "Read file" }} />),
    );
    expect(screen.getByTestId("live-run-status").textContent).toContain("Read file");
    rerender(
      wrap(<LiveRunStatus startedAt={null} retry={null} isAwaitingUser={false} isStopping step={null} />),
    );
    expect(screen.getByTestId("live-run-status").textContent).toContain("Stopping");
  });

  it("renders the waiting label", () => {
    render(wrap(<WaitingForAgent label="Compacting" />));
    expect(screen.getByText("Compacting")).toBeTruthy();
  });
});
