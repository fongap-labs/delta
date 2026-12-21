import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@delta/i18n/I18nContext";

const api = vi.hoisted(() => ({
  getA2aAgents: vi.fn(),
  registerA2aAgent: vi.fn(),
  removeA2aAgent: vi.fn(),
  setA2aAgentEnabled: vi.fn(),
}));
vi.mock("../api", () => api);

import { A2aAgentsSection } from "./A2aAgentsSection";

const renderView = () =>
  render(
    <I18nProvider locale="en-US">
      <A2aAgentsSection />
    </I18nProvider>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("A2aAgentsSection", () => {
  it("lists remote agents without tokens and toggles one", async () => {
    api.getA2aAgents.mockResolvedValue([
      { id: "local", title: "Local", url: "http://127.0.0.1:9", enabled: true, has_token: true },
    ]);
    api.setA2aAgentEnabled.mockResolvedValue([]);
    renderView();
    const row = await screen.findByTestId("a2a-agent-local");
    expect(row.textContent).toContain("Local");
    expect(row.textContent).not.toContain("secret");
    fireEvent.click(within(row).getByRole("button", { name: "Enabled" }));
    await waitFor(() => expect(api.setA2aAgentEnabled).toHaveBeenCalledWith("local", false));
  });

  it("registers a new agent and clears the form", async () => {
    api.getA2aAgents.mockResolvedValue([]);
    api.registerA2aAgent.mockResolvedValue([]);
    renderView();
    fireEvent.change(screen.getByLabelText("Agent id"), { target: { value: "remote" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Remote" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "https://agent.example.com" } });
    fireEvent.change(screen.getByLabelText("Token"), { target: { value: "t" } });
    fireEvent.click(screen.getByRole("button", { name: "Add A2A agent" }));
    await waitFor(() =>
      expect(api.registerA2aAgent).toHaveBeenCalledWith(
        "remote",
        "Remote",
        "https://agent.example.com",
        "t",
      ),
    );
    expect((screen.getByLabelText("Agent id") as HTMLInputElement).value).toBe("");
  });

  it("shows the runtime's refusal", async () => {
    api.getA2aAgents.mockResolvedValue([]);
    api.registerA2aAgent.mockRejectedValue(new Error("invalid url"));
    renderView();
    fireEvent.change(screen.getByLabelText("Agent id"), { target: { value: "remote" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Remote" } });
    fireEvent.change(screen.getByLabelText("URL"), { target: { value: "ftp://x" } });
    fireEvent.change(screen.getByLabelText("Token"), { target: { value: "t" } });
    fireEvent.click(screen.getByRole("button", { name: "Add A2A agent" }));
    expect((await screen.findByRole("alert")).textContent).toContain("invalid url");
  });
});
