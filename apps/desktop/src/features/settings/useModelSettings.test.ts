import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSettings, setLanguage } from "../../api";
import { useModelSettings } from "./useModelSettings";

vi.mock("../../api", () => ({
  getSettings: vi.fn(),
  setLanguage: vi.fn(),
}));

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  models: ["a", "b"],
  model: "a",
  model_labels: { a: "A" },
  model_context_windows: { a: 1000 },
  context_bar: true,
  model_ready: false,
  language: "zh-CN",
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useModelSettings", () => {
  it("loads the catalogue, default model and preferences", async () => {
    vi.mocked(getSettings).mockResolvedValue(snapshot() as never);
    const { result } = renderHook(() => useModelSettings());
    await act(async () => {
      await result.current.loadSettings();
    });
    expect(result.current.model).toBe("a");
    expect(result.current.models).toEqual(["a", "b"]);
    expect(result.current.modelLabels).toEqual({ a: "A" });
    expect(result.current.modelContextWindows).toEqual({ a: 1000 });
    expect(result.current.hasContextBar).toBe(true);
    expect(result.current.isModelReady).toBe(false);
    expect(result.current.locale).toBe("zh-CN");
  });

  it("follows a changed default unless the user picked another model", async () => {
    vi.mocked(getSettings).mockResolvedValue(snapshot() as never);
    const { result } = renderHook(() => useModelSettings());
    await act(async () => {
      await result.current.loadSettings();
    });

    vi.mocked(getSettings).mockResolvedValue(snapshot({ model: "b" }) as never);
    await act(async () => {
      await result.current.loadSettings();
    });
    expect(result.current.model).toBe("b");

    act(() => result.current.setModel("user-pick"));
    vi.mocked(getSettings).mockResolvedValue(snapshot({ model: "a" }) as never);
    await act(async () => {
      await result.current.loadSettings();
    });
    expect(result.current.model).toBe("user-pick");
  });

  it("persists a chosen language", () => {
    vi.mocked(setLanguage).mockResolvedValue(undefined as never);
    const { result } = renderHook(() => useModelSettings());
    act(() => result.current.setLocale("en-US"));
    expect(result.current.locale).toBe("en-US");
    expect(setLanguage).toHaveBeenCalledWith("en-US");
  });
});
