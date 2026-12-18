import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRuntimeState } from "../../api";
import { useForegroundLiveness } from "./useForegroundLiveness";

vi.mock("../../api", () => ({ getRuntimeState: vi.fn() }));

const setup = (isRunning = true) => {
  const foreground = { current: "s1" };
  const setRunning = vi.fn();
  renderHook(() =>
    useForegroundLiveness({
      isRunning,
      foregroundSessionIdRef: foreground as never,
      setRunning,
    }),
  );
  return { foreground, setRunning };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("useForegroundLiveness", () => {
  it("clears a lying running flag when the runtime is idle", async () => {
    vi.mocked(getRuntimeState).mockResolvedValue({ active: false } as never);
    const { setRunning } = setup();
    await vi.advanceTimersByTimeAsync(5000);
    expect(getRuntimeState).toHaveBeenCalledWith("s1");
    expect(setRunning).toHaveBeenCalledWith(false);
  });

  it("keeps the flag while the runtime reports an active turn", async () => {
    vi.mocked(getRuntimeState).mockResolvedValue({ active: true } as never);
    const { setRunning } = setup();
    await vi.advanceTimersByTimeAsync(5000);
    expect(setRunning).not.toHaveBeenCalled();
  });

  it("ignores an answer for a session the user left", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(getRuntimeState).mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }) as never,
    );
    const { foreground, setRunning } = setup();
    await vi.advanceTimersByTimeAsync(5000);
    foreground.current = "s2";
    resolve({ active: false });
    // Flush the answer without advancing to another poll tick.
    await vi.advanceTimersByTimeAsync(0);
    expect(setRunning).not.toHaveBeenCalled();
  });

  it("does not poll while idle", async () => {
    setup(false);
    await vi.advanceTimersByTimeAsync(10000);
    expect(getRuntimeState).not.toHaveBeenCalled();
  });
});
