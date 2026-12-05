import { beforeEach, describe, expect, it } from "vitest";
import { cachedPeek, clearStatusCache } from "./status-cache";

let clock = 0;
const now = () => clock;
const loader = () => {
  const calls: number[] = [];
  let release: (() => void) | null = null;
  const load = (value: number, gate = false) => () => {
    calls.push(value);
    return gate ? new Promise<number>(resolve => { release = () => resolve(value); }) : Promise.resolve(value);
  };
  return { calls, load, release: () => release?.() };
};
const settle = () => new Promise(r => setTimeout(r, 0));

beforeEach(() => { clearStatusCache(); clock = 1_000; });

describe("cachedPeek", () => {
  it("gives nothing on the first read, starts it, and serves the value once it has arrived", async () => {
    const l = loader();
    expect(cachedPeek("k", 60_000, l.load(1, true), now)).toBeUndefined();
    // a second reader while the first read runs shares it (no second load)
    expect(cachedPeek("k", 60_000, l.load(2), now)).toBeUndefined();
    l.release();
    await settle();
    clock += 59_000;
    expect(cachedPeek("k", 60_000, l.load(3), now)).toEqual({ value: 1, at: 1_000 });
    expect(l.calls).toEqual([1]);
  });

  it("serves a stale value at once and replaces it in the background", async () => {
    const l = loader();
    cachedPeek("k", 60_000, l.load(1), now);
    await settle();
    clock += 61_000;
    expect(cachedPeek("k", 60_000, l.load(2, true), now)?.value).toBe(1);
    expect(cachedPeek("k", 60_000, l.load(3), now)?.value).toBe(1);
    l.release();
    await settle();
    expect(cachedPeek("k", 60_000, l.load(4), now)).toEqual({ value: 2, at: 62_000 });
    expect(l.calls).toEqual([1, 2]);
  });

  it("does not serve a value far too old: it reads again and gives nothing meanwhile", async () => {
    const l = loader();
    cachedPeek("k", 60_000, l.load(1), now);
    await settle();
    clock += 7 * 60_000;
    expect(cachedPeek("k", 60_000, l.load(2), now)).toBeUndefined();
    await settle();
    expect(cachedPeek("k", 60_000, l.load(3), now)).toEqual({ value: 2, at: clock });
    expect(l.calls).toEqual([1, 2]);
  });

  it("keeps the old value when a background read fails, and the next reader tries again", async () => {
    cachedPeek("k", 60_000, () => Promise.resolve(1), now);
    await settle();
    clock += 61_000;
    expect(cachedPeek("k", 60_000, () => Promise.reject(new Error("db")), now)?.value).toBe(1);
    await settle();
    expect(cachedPeek("k", 60_000, () => Promise.resolve(2), now)?.value).toBe(1);
    await settle();
    expect(cachedPeek("k", 60_000, () => Promise.resolve(3), now)).toEqual({ value: 2, at: clock });
  });

  it("tries again after a failed first read", async () => {
    expect(cachedPeek("k", 60_000, () => Promise.reject(new Error("db")), now)).toBeUndefined();
    await settle();
    expect(cachedPeek("k", 60_000, () => Promise.resolve(5), now)).toBeUndefined();
    await settle();
    expect(cachedPeek("k", 60_000, () => Promise.resolve(6), now)?.value).toBe(5);
  });
});
