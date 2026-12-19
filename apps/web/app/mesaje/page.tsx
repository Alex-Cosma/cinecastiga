import type { Metadata } from "next";
import InfoMark from "@/components/InfoMark";
import MyMessages from "./MyMessages";
import "../legal.css";
import "./mesaje.css";

export const metadata: Metadata = { title: "Mesajele mele", robots: { index: false, follow: false } };

/**
 * „Mesajele mele” (owner, 6 December 2026): what a visitor sent through „Feedback”, with the state and the conversation
 * that followed (19 December 2026: the administrator's answers and the author's own). Only the author reads them: the page knows the tickets by the keys this browser keeps (and by
 * the account, signed in), and a private link (`/mesaje#<id>.<key>`) adds its ticket to this browser. The page itself
 * holds nothing: everything is read in the browser.
 *
 * No sentence under the title (owner, 6 December 2026: no boilerplate text): who sees the messages and what the list
 * depends on open from the "i" beside it.
 */
export default function MesajePage() {
  return (
    <article className="lg msg">
      <header className="msg-top">
        <h1>Mesajele mele</h1>
        <InfoMark title="Cine le vede" text="Doar tu și administratorii. Lista ține de acest browser și, dacă ai cont, de contul tău. Pe alt dispozitiv, mesajul se deschide cu linkul lui privat; cine are linkul îl poate citi și poate răspunde. Dacă ștergi datele browserului, mesajele se regăsesc doar cu linkul." />
      </header>
      <MyMessages />
    </article>
  );
}
