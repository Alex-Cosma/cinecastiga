import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetTicket, hasTickets, localTickets, markSeen, newTicketKey, noteAccountTickets, rememberTicket, ticketCounts, unseenIds, unseenTickets } from "./tickets";
import { feedbackKeyValid, type FeedbackTicket } from "../../lib/feedback-shared";

const ID = (n: number) => `0b0e7a52-6a1c-4c58-9d0e-3f1c2b7a9e${String(n).padStart(2, "0")}`;
const ticket = (n: number, patch: Partial<FeedbackTicket> = {}): FeedbackTicket => ({ id: ID(n), category: "data", message: "Valoarea afișată pare diferită de sursă.", sourcePath: null,
  createdAt: "2026-12-05T04:45:00.000Z", status: "new", reply: null, updatedAt: null, by: "browser", aboutAt: null, ...patch });

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } });
});

describe("the tickets a browser keeps", () => {
  it("makes keys of 32 base64url characters, never the same twice", () => {
    const a = newTicketKey(), b = newTicketKey();
    expect(feedbackKeyValid(a)).toBe(true); expect(feedbackKeyValid(b)).toBe(true); expect(a).not.toBe(b);
  });
  it("remembers newest first, once each, and forgets on request", () => {
    const k = newTicketKey();
    rememberTicket({ id: ID(1), key: k }); rememberTicket({ id: ID(2), key: k }); rememberTicket({ id: ID(1), key: k });
    expect(localTickets().map((t) => t.id)).toEqual([ID(1), ID(2)]);
    forgetTicket(ID(1));
    expect(localTickets().map((t) => t.id)).toEqual([ID(2)]);
  });
  it("reads a damaged or refused storage as empty", () => {
    localStorage.setItem("cc_feedback_tickets", "{not json");
    expect(localTickets()).toEqual([]);
    localStorage.setItem("cc_feedback_tickets", JSON.stringify([{ id: "bad", key: "x" }, null, 7]));
    expect(localTickets()).toEqual([]);
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("refused"); }, setItem: () => { throw new Error("refused"); } });
    expect(localTickets()).toEqual([]);
    expect(() => rememberTicket({ id: ID(1), key: newTicketKey() })).not.toThrow();
  });
  it("counts an answer as new until it was looked at, and again when it changes", () => {
    const k = newTicketKey();
    rememberTicket({ id: ID(1), key: k }); rememberTicket({ id: ID(2), key: k });
    const untouched = ticket(1), answered = ticket(2, { status: "working", reply: "Verificăm.", updatedAt: "2026-12-06T08:00:00.000Z" });
    expect(unseenTickets([untouched, answered])).toBe(1);
    // The page marks these very tickets „Răspuns nou” before it counts them as read.
    expect([...unseenIds([untouched, answered])]).toEqual([ID(2)]);
    markSeen([untouched, answered]);
    expect(unseenTickets([untouched, answered])).toBe(0);
    expect(localTickets().some((t) => t.done)).toBe(false);
    const closed = { ...answered, status: "resolved" as const, updatedAt: "2026-12-06T09:00:00.000Z" };
    expect(unseenTickets([untouched, closed])).toBe(1);
    markSeen([untouched, closed]);
    // Closed and read: nothing more to ask about it in the background.
    expect(localTickets().find((t) => t.id === ID(2))?.done).toBe(true);
    expect(localTickets().find((t) => t.id === ID(1))?.done).toBeUndefined();
  });
  it("knows an author has messages by this browser's keys or by the account's tickets", () => {
    noteAccountTickets(0);
    expect(hasTickets()).toBe(false);
    noteAccountTickets(2);
    expect(hasTickets()).toBe(true);
    noteAccountTickets(0);
    rememberTicket({ id: ID(1), key: newTicketKey() });
    expect(hasTickets()).toBe(true);
  });
  it("counts for the button the open tickets and the closed ones not read yet", () => {
    const open = ticket(1), working = ticket(2, { status: "working", reply: "Verificăm.", updatedAt: "2026-12-06T08:00:00.000Z" });
    const closed = ticket(3, { status: "resolved", reply: "Corectat.", updatedAt: "2026-12-06T09:00:00.000Z" });
    expect(ticketCounts([])).toEqual({ live: 0, news: 0 });
    // Waiting, answered and still open, closed and unread: all three matter; two carry something new.
    expect(ticketCounts([open, working, closed])).toEqual({ live: 3, news: 2 });
    markSeen([open, working, closed]);
    // Read: the closed one leaves the number, the open ones stay, nothing is new.
    expect(ticketCounts([open, working, closed])).toEqual({ live: 2, news: 0 });
    // A closed ticket that is answered again comes back until it is read.
    expect(ticketCounts([{ ...closed, reply: "Corectat și în listă.", updatedAt: "2026-12-06T10:00:00.000Z" }])).toEqual({ live: 1, news: 1 });
  });
});

