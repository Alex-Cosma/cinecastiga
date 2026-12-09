import { describe, expect, it } from "vitest";
import { ApiBusyError, createGate } from "./gate";

const hold = () => { let release!: () => void; const done = new Promise<void>((r) => { release = r; }); return { done, release }; };
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the API's gate", () => {
  it("runs at most `max` reads at once and starts the next when one ends", async () => {
    const gate = createGate(2, 5, 1_000), a = hold(), b = hold(), order: string[] = [];
    const first = gate.run(async () => { order.push("a"); await a.done; }), second = gate.run(async () => { order.push("b"); await b.done; });
    const third = gate.run(async () => { order.push("c"); });
    await settle();
    expect(order).toEqual(["a", "b"]);
    expect([gate.running(), gate.waiting()]).toEqual([2, 1]);
    a.release();
    await first; await third;
    expect(order).toEqual(["a", "b", "c"]);
    b.release();
    await second;
    expect([gate.running(), gate.waiting()]).toEqual([0, 0]);
  });

  it("tells a request to come back at once when the wait is full", async () => {
    const gate = createGate(1, 1, 1_000), a = hold();
    const first = gate.run(() => a.done), second = gate.run(async () => "second");
    await expect(gate.run(async () => "third")).rejects.toBeInstanceOf(ApiBusyError);
    a.release();
    await first;
    await expect(second).resolves.toBe("second");
  });

  it("gives up a wait that lasts too long, and the place is free again", async () => {
    const gate = createGate(1, 5, 20), a = hold();
    const first = gate.run(() => a.done);
    await expect(gate.run(async () => "late")).rejects.toBeInstanceOf(ApiBusyError);
    expect(gate.waiting()).toBe(0);
    a.release();
    await first;
    await expect(gate.run(async () => "next")).resolves.toBe("next");
  });

  it("frees its place when a read fails", async () => {
    const gate = createGate(1, 1, 100);
    await expect(gate.run(async () => { throw new Error("db"); })).rejects.toThrow("db");
    await expect(gate.run(async () => 1)).resolves.toBe(1);
  });
});
