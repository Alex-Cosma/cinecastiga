import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESERVE_ASK_AGAIN_MS, reserveAskingAgain } from "./reserve.js";
import { createDb } from "./client.js";

type Connection = { name: string; release: () => void };
/** A pool whose answers the test gives by hand: `asks[i]` settles the i-th request. */
function pool() {
  const asks: { resolve: (c: Connection) => void; reject: (e: unknown) => void }[] = [];
  const released: string[] = [];
  const reserve = () => new Promise<Connection>((resolve, reject) => { asks.push({ resolve, reject }); });
  const connection = (name: string): Connection => ({ name, release: () => released.push(name) });
  return { asks, released, reserve, connection };
}

describe("a reserved connection is asked for again when the pool does not answer (3 December 2026)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("returns the answer of one request when it comes in time, and leaves no timer behind", async () => {
    const p = pool(), reserve = reserveAskingAgain(p.reserve);
    const got = reserve();
    p.asks[0]!.resolve(p.connection("first"));
    expect((await got).name).toBe("first");
    expect(p.asks).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("asks again after the wait when the first request is lost, and returns the second answer", async () => {
    const p = pool(), reserve = reserveAskingAgain(p.reserve);
    const got = reserve();
    await vi.advanceTimersByTimeAsync(RESERVE_ASK_AGAIN_MS - 1);
    expect(p.asks).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(p.asks).toHaveLength(2);
    p.asks[1]!.resolve(p.connection("second"));
    expect((await got).name).toBe("second");
    expect(p.released).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the place in the queue: the first request's late answer is returned, and the other is released", async () => {
    const p = pool(), reserve = reserveAskingAgain(p.reserve, 50);
    const got = reserve();
    await vi.advanceTimersByTimeAsync(120);
    expect(p.asks).toHaveLength(3);
    p.asks[0]!.resolve(p.connection("first"));
    expect((await got).name).toBe("first");
    p.asks[2]!.resolve(p.connection("third"));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.released).toEqual(["third"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(p.asks).toHaveLength(3);
  });

  it("passes on a refusal, and releases an answer that comes after it", async () => {
    const p = pool(), reserve = reserveAskingAgain(p.reserve, 50);
    const got = reserve();
    await vi.advanceTimersByTimeAsync(50);
    p.asks[0]!.reject(new Error("CONNECTION_CLOSED"));
    await expect(got).rejects.toThrow("CONNECTION_CLOSED");
    p.asks[1]!.resolve(p.connection("second"));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.released).toEqual(["second"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("every pool the client opens asks again", () => {
  it("replaces the pool's reserve", async () => {
    const { sql } = createDb("postgres://u:p@127.0.0.1:1/seap_test_none");
    expect(sql.reserve.name).toBe("");
    await sql.end({ timeout: 0 });
  });
});
