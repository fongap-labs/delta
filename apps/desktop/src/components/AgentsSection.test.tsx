import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@delta/i18n/I18nContext";
import type { ExternalAgent } from "../api";

const api = vi.hoisted(() => ({
  getAgents: vi.fn(),
  registerAgent: vi.fn(),
  setAgentEnabled: vi.fn(),
  rollbackAgent: vi.fn(),
  getA2aAgents: vi.fn().mockResolvedValue([]),
  registerA2aAgent: vi.fn(),
  removeA2aAgent: vi.fn(),
  setA2aAgentEnabled: vi.fn(),
}));
vi.mock("../api", () => api);

import { AgentsSection } from "./AgentsSection";

const row = (
  id = "codex",
  state = "disabled",
  hasBackup = false,
): ExternalAgent => ({
  id,
  descriptor: {
    id,
    title: id,
    version: "external",
    protocols: ["cli"],
    capabilities: {},
  },
  command: {
    program: "C:\\bin\\codex.exe",
    args: ["--serve"],
    env_keys: ["HOME"],
    event_stream: "stdout",
  },
  state,
  generation: 1,
  has_backup: hasBackup,
});

const renderView = () =>
  render(
    <I18nProvider locale="en-US">
      <AgentsSection />
    </I18nProvider>,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AgentsSection", () => {
  it("lists configured agents with their state", async () => {
    api.getAgents.mockResolvedValue([row(), row("claude", "enabled")]);
    renderView();
    expect(await screen.findAllByTestId("agent-row")).toHaveLength(2);
    expect(screen.getAllByTestId("agent-state")[1].textContent).toBe("enabled");
  });

  it("toggles an agent and refreshes", async () => {
    api.getAgents.mockResolvedValue([row()]);
    api.setAgentEnabled.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("agent-row");
    fireEvent.click(screen.getByRole("button", { name: "Enable" }));
    await waitFor(() =>
      expect(api.setAgentEnabled).toHaveBeenCalledWith("codex", true),
    );
    expect(api.getAgents).toHaveBeenCalledTimes(2);
  });

  it("offers rollback only when a rollback point exists", async () => {
    api.getAgents.mockResolvedValue([row("codex", "disabled", true)]);
    api.rollbackAgent.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("agent-row");
    fireEvent.click(screen.getByRole("button", { name: "Roll back" }));
    await waitFor(() => expect(api.rollbackAgent).toHaveBeenCalledWith("codex"));
  });

  it("registers a parsed command with declared capabilities", async () => {
    api.getAgents.mockResolvedValue([]);
    api.registerAgent.mockResolvedValue(undefined);
    renderView();
    await screen.findByTestId("agents-empty");
    const add = screen.getByRole("button", { name: "Add" });
    expect((add as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("agent id"), { target: { value: "codex" } });
    fireEvent.change(screen.getByLabelText("display name"), { target: { value: "Codex" } });
    fireEvent.change(screen.getByLabelText("absolute program path"), {
      target: { value: "C:\\bin\\codex.exe" },
    });
    fireEvent.change(screen.getByLabelText("one argument per line"), {
      target: { value: "--serve\n--port 1\n" },
    });
    fireEvent.change(screen.getByLabelText("KEY=VALUE per line"), {
      target: { value: "HOME=C:\\Users\\delta\nMODE=fast\n" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "streaming" }));
    fireEvent.change(screen.getByLabelText("Event stream"), {
      target: { value: "stderr" },
    });
    fireEvent.click(add);
    await waitFor(() =>
      expect(api.registerAgent).toHaveBeenCalledWith({
        id: "codex",
        title: "Codex",
        program: "C:\\bin\\codex.exe",
        args: ["--serve", "--port 1"],
        env: { HOME: "C:\\Users\\delta", MODE: "fast" },
        capabilities: { streaming: true },
        eventStream: "stderr",
      }),
    );
  });

  it("refuses an environment line that is not KEY=VALUE", async () => {
    api.getAgents.mockResolvedValue([]);
    renderView();
    await screen.findByTestId("agents-empty");
    fireEvent.change(screen.getByLabelText("agent id"), { target: { value: "codex" } });
    fireEvent.change(screen.getByLabelText("display name"), { target: { value: "Codex" } });
    fireEvent.change(screen.getByLabelText("absolute program path"), {
      target: { value: "C:\\bin\\codex.exe" },
    });
    fireEvent.change(screen.getByLabelText("KEY=VALUE per line"), {
      target: { value: "NOT A PAIR" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByTestId("agents-error")).textContent).toContain(
      "Invalid environment line",
    );
    expect(api.registerAgent).not.toHaveBeenCalled();
  });

  it("shows an authority error instead of an empty success", async () => {
    api.getAgents.mockRejectedValue(new Error("authority is corrupt"));
    renderView();
    expect((await screen.findByTestId("agents-error")).textContent).toContain(
      "authority is corrupt",
    );
  });
});
