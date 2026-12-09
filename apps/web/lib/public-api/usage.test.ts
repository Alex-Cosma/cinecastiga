import { beforeEach, describe, expect, it } from "vitest";
import type { ApiKeyStore, UsageDelta } from "./keys";
import { flushUsage, pendingUsage, recordUsage, resetUsage } from "./usage";

function store(fail = false) {
  const written: UsageDelta[][] = [], used: Map<string, Date>[] = [];
  let failing = fail;
  return { written, used, mend: () => { failing = false; },
    store: { addUsage: async (deltas: UsageDelta[], lastUsed: Map<string, Date>) => { if (failing) throw new Error("db"); written.push(deltas); used.push(lastUsed); } } as unknown as ApiKeyStore };
}
beforeEach(() => resetUsage());

describe("the traffic counters", () => {
  it("adds requests up by key, hour, endpoint and outcome, and writes them in one go", async () => {
    const s = store(), at = (iso: string) => new Date(iso);
    recordUsage(s.store, "k1", "signals", "ok", 12, at("2026-12-09T10:05:00Z"));
    recordUsage(s.store, "k1", "signals", "ok", 8, at("2026-12-09T10:55:00Z"));
    recordUsage(s.store, "k1", "signals", "limited", 1, at("2026-12-09T10:56:00Z"));
    recordUsage(s.store, "k1", "signals", "ok", 5, at("2026-12-09T11:01:00Z"));
    recordUsage(s.store, "k2", "institutions", "not_modified", 1, at("2026-12-09T11:02:00Z"));
    expect(pendingUsage()).toBe(5);
    await flushUsage(s.store);
    expect(s.written).toHaveLength(1);
    expect(s.written[0]!.map((d) => [d.keyId, d.hour.toISOString(), d.endpoint, d.outcome, d.requests, d.ms])).toEqual([
      ["k1", "2026-12-09T10:00:00.000Z", "signals", "ok", 2, 20], ["k1", "2026-12-09T10:00:00.000Z", "signals", "limited", 1, 1],
      ["k1", "2026-12-09T11:00:00.000Z", "signals", "ok", 1, 5], ["k2", "2026-12-09T11:00:00.000Z", "institutions", "not_modified", 1, 1]]);
    expect(s.used[0]!.get("k1")!.toISOString()).toBe("2026-12-09T11:01:00.000Z");
    expect(pendingUsage()).toBe(0);
    await flushUsage(s.store);
    expect(s.written).toHaveLength(1);
  });

  it("keeps the counts of a write that failed and sends them with the next", async () => {
    const s = store(true);
    recordUsage(s.store, "k1", "signals", "ok", 10, new Date("2026-12-09T10:05:00Z"));
    await flushUsage(s.store);
    expect([s.written.length, pendingUsage()]).toEqual([0, 1]);
    recordUsage(s.store, "k1", "signals", "ok", 10, new Date("2026-12-09T10:06:00Z"));
    s.mend();
    await flushUsage(s.store);
    expect(s.written[0]!.map((d) => d.requests)).toEqual([2]);
  });
});
