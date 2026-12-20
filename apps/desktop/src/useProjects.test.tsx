import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useProjects } from "./sessionGroups";

// The hook is a mirror of the Rust project authority: it never writes grouping itself.
const api = vi.hoisted(() => ({
  getProjects: vi.fn(),
  createProject: vi.fn(),
  renameProject: vi.fn(),
  removeProject: vi.fn(),
  toggleProject: vi.fn(),
  assignProject: vi.fn(),
}));

vi.mock("./api", () => api);

describe("useProjects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getProjects.mockResolvedValue({ projects: [], assign: {} });
  });

  it("loads the runtime's grouping on mount", async () => {
    api.getProjects.mockResolvedValue({
      projects: [{ id: "p1", name: "Work" }],
      assign: { s1: "p1" },
    });
    const { result } = renderHook(() => useProjects());
    await waitFor(() => expect(result.current.projects).toEqual([{ id: "p1", name: "Work" }]));
    expect(result.current.assign).toEqual({ s1: "p1" });
  });

  it("creates through the runtime and exposes its id", async () => {
    api.createProject.mockResolvedValue({
      id: "p2",
      projects: [{ id: "p2", name: "New" }],
      assign: {},
    });
    const { result } = renderHook(() => useProjects());
    await waitFor(() => expect(api.getProjects).toHaveBeenCalled());
    let id = "";
    await act(async () => {
      id = await result.current.create("New");
    });
    expect(id).toBe("p2");
    expect(result.current.projects).toEqual([{ id: "p2", name: "New" }]);
  });

  it("keeps the mirror unchanged when a mutation fails", async () => {
    api.getProjects.mockResolvedValue({ projects: [{ id: "p1", name: "Work" }], assign: {} });
    api.toggleProject.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useProjects());
    await waitFor(() => expect(result.current.projects).toHaveLength(1));
    act(() => {
      result.current.toggle("p1");
    });
    await waitFor(() => expect(api.toggleProject).toHaveBeenCalledWith("p1"));
    expect(result.current.projects).toEqual([{ id: "p1", name: "Work" }]);
  });
});
