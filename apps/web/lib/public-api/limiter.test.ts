import { beforeEach, describe, expect, it } from "vitest";
import { needsDaySeed, resetLimits, romanianDay, romanianDayStart, secondsToRomanianMidnight, seedDay, takeRequest } from "./limiter";

const limits = { perMinute: 60, perDay: 5000 };
const at = (iso: string) => new Date(iso);
beforeEach(() => resetLimits());

describe("the Romanian day", () => {
  it("starts at midnight in Romania, winter and summer", () => {
    expect(romanianDay(at("2026-12-09T21:59:59Z"))).toBe("2026-12-09");
    expect(romanianDay(at("2026-12-09T22:00:00Z"))).toBe("2026-12-10");
    expect(romanianDayStart(at("2026-12-09T10:15:00Z")).toISOString()).toBe("2026-12-08T22:00:00.000Z");
    expect(romanianDayStart(at("2026-07-01T10:15:00Z")).toISOString()).toBe("2026-06-30T21:00:00.000Z");
    expect(secondsToRomanianMidnight(at("2026-12-09T21:59:00Z"))).toBe(60);
  });
});

describe("a key's limits", () => {
  it("lets a burst up to the minute's limit through, then refuses with the wait for one request", () => {
    const now = at("2026-12-09T10:00:00Z");
    for (let i = 0; i < 60; i++) expect(takeRequest("k", limits, now).ok).toBe(true);
    const refused = takeRequest("k", limits, now);
    expect(refused).toMatchObject({ ok: false, by: "minute", retryAfter: 1, minuteLeft: 0, dayLeft: 4940 });
    // a second later one request has refilled; the refusals counted nothing against the day
    expect(takeRequest("k", limits, at("2026-12-09T10:00:01Z"))).toMatchObject({ ok: true, dayLeft: 4939 });
    expect(takeRequest("k", limits, at("2026-12-09T10:00:01Z")).ok).toBe(false);
  });

  it("refills evenly and never above the limit", () => {
    const start = at("2026-12-09T10:00:00Z");
    for (let i = 0; i < 60; i++) takeRequest("k", limits, start);
    expect(takeRequest("k", limits, at("2026-12-09T10:00:30Z")).minuteLeft).toBe(29);
    expect(takeRequest("k", limits, at("2026-12-09T12:00:00Z")).minuteLeft).toBe(59);
  });

  it("stops at the day's limit until the Romanian midnight, then starts again", () => {
    const day = { perMinute: 600, perDay: 3 };
    for (let i = 0; i < 3; i++) expect(takeRequest("k", day, at("2026-12-09T20:00:00Z")).ok).toBe(true);
    expect(takeRequest("k", day, at("2026-12-09T21:00:00Z"))).toMatchObject({ ok: false, by: "day", retryAfter: 3600, dayLeft: 0 });
    expect(takeRequest("k", day, at("2026-12-09T22:00:00Z"))).toMatchObject({ ok: true, dayLeft: 2 });
  });

  it("keeps each key's counts apart", () => {
    const one = { perMinute: 1, perDay: 10 }, now = at("2026-12-09T10:00:00Z");
    expect(takeRequest("a", one, now).ok).toBe(true);
    expect(takeRequest("a", one, now).ok).toBe(false);
    expect(takeRequest("b", one, now).ok).toBe(true);
  });

  it("starts the day's count from the traffic counters once after a restart", () => {
    const now = at("2026-12-09T10:00:00Z");
    expect(needsDaySeed("k")).toBe(true);
    seedDay("k", limits, 4999, now);
    expect(needsDaySeed("k")).toBe(false);
    expect(takeRequest("k", limits, now)).toMatchObject({ ok: true, dayLeft: 0 });
    expect(takeRequest("k", limits, now)).toMatchObject({ ok: false, by: "day" });
    // a second seed changes nothing
    seedDay("k", limits, 0, now);
    expect(takeRequest("k", limits, now).ok).toBe(false);
  });

  it("applies a lowered limit at once", () => {
    const now = at("2026-12-09T10:00:00Z");
    takeRequest("k", limits, now);
    expect(takeRequest("k", { perMinute: 2, perDay: 5000 }, now).minuteLeft).toBe(1);
  });
});
