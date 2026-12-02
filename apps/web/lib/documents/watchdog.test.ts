import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stallWatchdog } from "./watchdog";

describe("the document worker's watch over its loop", () => {
  let clock = 0;
  const now = () => clock;
  const pass = (ms: number) => { clock += ms; vi.advanceTimersByTime(ms); };
  beforeEach(() => { clock = 0; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("says nothing while the loop keeps turning", () => {
    const stalled = vi.fn(), dog = stallWatchdog(stalled, 60_000, 1_000, now);
    for (let i = 0; i < 600; i++) { dog.beat(); pass(1_000); }
    expect(stalled).not.toHaveBeenCalled();
    dog.stop();
  });

  it("reports a loop that stopped turning, once, with how long it has been silent", () => {
    const stalled = vi.fn(), dog = stallWatchdog(stalled, 60_000, 1_000, now);
    dog.beat();
    pass(59_000);
    expect(stalled).not.toHaveBeenCalled();
    pass(1_000);
    expect(stalled).toHaveBeenCalledTimes(1);
    expect(stalled.mock.calls[0]![0]).toBeGreaterThanOrEqual(60_000);
    pass(600_000);
    expect(stalled).toHaveBeenCalledTimes(1);
    dog.stop();
  });

  it("does not count before the first turn, while at rest, or after it is stopped", () => {
    const stalled = vi.fn(), dog = stallWatchdog(stalled, 60_000, 1_000, now);
    pass(600_000);
    dog.beat(); dog.rest();
    pass(600_000);
    dog.beat(); dog.stop();
    pass(600_000);
    expect(stalled).not.toHaveBeenCalled();
  });

  it("counts again from the next turn after a rest", () => {
    const stalled = vi.fn(), dog = stallWatchdog(stalled, 60_000, 1_000, now);
    dog.beat(); dog.rest(); pass(120_000); dog.beat(); pass(61_000);
    expect(stalled).toHaveBeenCalledTimes(1);
    dog.stop();
  });
});
