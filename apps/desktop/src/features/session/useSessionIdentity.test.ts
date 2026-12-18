import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRuntimeState, getSessionMessages } from "../../api";
import { useSessionIdentity } from "./useSessionIdentity";

vi.mock("../../api", () => ({
  getRuntimeState: vi.fn(),
  getSessionMessages: vi.fn(),
}));

const setup = () => {
  const props = {
    newId: () => "s1",
    workspace: null as string | null,
    showSession: vi.fn(),
    setTodo: vi.fn(),
    setStreaming: vi.fn(),
    setRunning: vi.fn(),
    setWorkspace: vi.fn(),
    setBranch: vi.fn(),
    setItems: vi.fn(),
    setUsage: vi.fn(),
  };
  const view = renderHook(() => useSessionIdentity(props));
  return { props, view };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getRuntimeState).mockResolvedValue({ active: true } as never);
  vi.mocked(getSessionMessages).mockResolvedValue([] as never);
});

describe("useSessionIdentity", () => {
  it("activates the selected session and loads its transcript", async () => {
    const { props, view } = setup();
    await act(async () => view.result.current.selectSession("s2", "D:/ws"));
    expect(view.result.current.sessionId).toBe("s2");
    expect(view.result.current.foregroundSessionIdRef.current).toBe("s2");
    expect(props.showSession).toHaveBeenCalled();
    expect(props.setWorkspace).toHaveBeenCalledWith("D:/ws");
    expect(props.setItems).toHaveBeenCalledWith([]);
    expect(props.setUsage).toHaveBeenCalled();
  });

  it("ignores a transcript that arrives after the user moved on", async () => {
    let resolve!: (value: never[]) => void;
    vi.mocked(getSessionMessages).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }) as never,
    );
    const { props, view } = setup();
    let pending!: Promise<void>;
    act(() => {
      pending = view.result.current.selectSession("s2", "");
    });
    act(() => view.result.current.activateSession("s3"));
    await act(async () => {
      resolve([]);
      await pending;
    });
    expect(props.setItems).not.toHaveBeenCalled();
  });
});
