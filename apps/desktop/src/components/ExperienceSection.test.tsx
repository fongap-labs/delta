import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@delta/i18n/I18nContext";
import type { Promotion } from "../api";

const api = vi.hoisted(() => ({
  getPromotions: vi.fn(),
  proposePromotion: vi.fn(),
  evaluatePromotion: vi.fn(),
  promotePromotion: vi.fn(),
  rejectPromotion: vi.fn(),
  rollbackPromotion: vi.fn(),
}));
vi.mock("../api", () => api);

import { ExperienceSection } from "./ExperienceSection";

const row = (over: Partial<Promotion> = {}): Promotion => ({
  id: "p1",
  kind: "method",
  title: "Weekly report",
  content: "summarize the meetings, then file the todo list",
  source_runs: ["run-1"],
  requested_permissions: [],
  state: "candidate",
  version: 0,
  evaluation: null,
  ...over,
});

const renderView = () =>
  render(
    <I18nProvider locale="en-US">
      <ExperienceSection />
    </I18nProvider>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExperienceSection", () => {
  it("lists proposals with their state", async () => {
    api.getPromotions.mockResolvedValue([row(), row({ id: "p2", state: "promoted", version: 1 })]);
    renderView();
    expect(await screen.findAllByTestId("promotion-row")).toHaveLength(2);
    expect(screen.getAllByTestId("promotion-state")[1].textContent).toBe("promoted");
  });

  it("evaluates a candidate and refreshes", async () => {
    api.getPromotions.mockResolvedValue([row()]);
    api.evaluatePromotion.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("promotion-row");
    fireEvent.click(screen.getByRole("button", { name: "Evaluate" }));
    await waitFor(() => expect(api.evaluatePromotion).toHaveBeenCalledWith("p1"));
    expect(api.getPromotions).toHaveBeenCalledTimes(2);
  });

  it("promotes only an eligible evaluation", async () => {
    api.getPromotions.mockResolvedValue([
      row({
        state: "evaluated",
        evaluation: { eligible: true, score: 50, reasons: [] },
      }),
      row({
        id: "p2",
        state: "evaluated",
        evaluation: { eligible: false, score: 0, reasons: ["no successful run backs it"] },
      }),
    ]);
    api.promotePromotion.mockResolvedValue(undefined);
    renderView();
    await screen.findAllByTestId("promotion-row");
    expect(screen.getAllByRole("button", { name: "Promote" })).toHaveLength(1);
    expect(screen.getByText(/no successful run backs it/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Promote" }));
    await waitFor(() => expect(api.promotePromotion).toHaveBeenCalledWith("p1"));
  });

  it("rolls back a promoted method", async () => {
    api.getPromotions.mockResolvedValue([row({ state: "promoted", version: 1 })]);
    api.rollbackPromotion.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("promotion-row");
    fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(api.rollbackPromotion).toHaveBeenCalledWith("p1"));
  });

  it("proposes a parsed candidate", async () => {
    api.getPromotions.mockResolvedValue([]);
    api.proposePromotion.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("experience-empty");
    fireEvent.change(screen.getByLabelText("title"), { target: { value: " Weekly report " } });
    fireEvent.change(screen.getByLabelText("the method, in full"), {
      target: { value: " step one " },
    });
    fireEvent.change(screen.getByLabelText("source runs, comma separated"), {
      target: { value: "run-1, run-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose" }));
    await waitFor(() =>
      expect(api.proposePromotion).toHaveBeenCalledWith({
        kind: "method",
        title: "Weekly report",
        content: "step one",
        sourceRuns: ["run-1", "run-2"],
        successfulRuns: 2,
        failedRuns: 0,
        validatedArtifacts: 1,
      }),
    );
  });

  it("shows an authority error instead of an empty success", async () => {
    api.getPromotions.mockRejectedValue(new Error("authority is corrupt"));
    renderView();
    expect((await screen.findByTestId("experience-error")).textContent).toContain(
      "authority is corrupt",
    );
  });
});
