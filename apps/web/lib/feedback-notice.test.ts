import { describe, expect, it, vi } from "vitest";
import { deliverFeedbackNotice, feedbackNotice, noticeOrigin } from "./feedback-notice";

const ticket = { id:"0b0e7a52-6a1c-4c58-9d0e-3f1c2b7a9e10", key:"AbCdEfGhIjKlMnOpQrStUvWxYz012-_9", status:"resolved" as const, reply:"Am corectat valoarea.", createdAt:"2026-12-05T04:45:00Z" };

describe("the notice that a ticket was answered", () => {
  it("carries the answer, the state and the private link, and says the address was erased at closing", () => {
    const { subject,text } = feedbackNotice(ticket,"https://cinecastiga.ro");
    expect(subject).toBe("Răspuns la mesajul tău — cinecâștigă?");
    expect(text).toContain("în 5 decembrie 2026");
    expect(text).toContain("Stare: rezolvat");
    expect(text).toContain("Am corectat valoarea.");
    expect(text).toContain(`https://cinecastiga.ro/mesaje#${ticket.id}.${ticket.key}`);
    expect(text).toContain("Am șters adresa ta de e-mail");
  });
  it("says another mail follows while the ticket is open, and has no key to show for an account's ticket", () => {
    const { text } = feedbackNotice({ ...ticket,status:"working",key:null },"https://cinecastiga.ro");
    expect(text).toContain("Îți mai scriem când închidem mesajul");
    expect(text).toContain("https://cinecastiga.ro/mesaje\n");
    expect(text).not.toContain("#");
  });
  it("names a closing without an answer as what it is", () => {
    const { subject,text } = feedbackNotice({ ...ticket,status:"declined",reply:null },"https://cinecastiga.ro");
    expect(subject).toBe("Mesajul tău a fost închis — cinecâștigă?");
    expect(text).toContain("Am închis mesajul");
    expect(text).toContain("Stare: nu schimbăm");
  });
  it("takes the site's address from the deployment only", () => {
    expect(noticeOrigin({ BETTER_AUTH_URL:"https://cinecastiga.ro" })).toBe("https://cinecastiga.ro");
    expect(noticeOrigin({ BETTER_AUTH_URL:"http://localhost:3201" })).toBe("http://localhost:3201");
    expect(noticeOrigin({ BETTER_AUTH_URL:"http://cinecastiga.ro" })).toBeNull();
    expect(noticeOrigin({})).toBeNull();
  });
  it("says what happened to the mail and never throws", async () => {
    const sent = vi.fn().mockResolvedValue(true);
    expect(await deliverFeedbackNotice("a@b.ro",ticket,sent,"https://cinecastiga.ro")).toBe("sent");
    expect(sent).toHaveBeenCalledWith("a@b.ro","Răspuns la mesajul tău — cinecâștigă?",expect.stringContaining("Am corectat valoarea."));
    expect(await deliverFeedbackNotice("a@b.ro",ticket,vi.fn().mockResolvedValue(false),"https://cinecastiga.ro")).toBe("unavailable");
    expect(await deliverFeedbackNotice("a@b.ro",ticket,vi.fn().mockRejectedValue(new Error("smtp")),"https://cinecastiga.ro")).toBe("failed");
    const never = vi.fn();
    expect(await deliverFeedbackNotice("a@b.ro",ticket,never,null)).toBe("unavailable");
    expect(never).not.toHaveBeenCalled();
  });
});
