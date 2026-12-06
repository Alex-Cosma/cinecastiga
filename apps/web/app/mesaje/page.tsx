import type { Metadata } from "next";
import MyMessages from "./MyMessages";
import "../legal.css";
import "./mesaje.css";

export const metadata: Metadata = { title: "Mesajele mele", robots: { index: false, follow: false } };

/**
 * „Mesajele mele” (owner, 6 December 2026): what a visitor sent through „Feedback”, with the state and the answer the
 * administrator gave. Only the author reads them: the page knows the tickets by the keys this browser keeps (and by
 * the account, signed in), and a private link (`/mesaje#<id>.<key>`) adds its ticket to this browser. The page itself
 * holds nothing: everything is read in the browser.
 */
export default function MesajePage() {
  return (
    <article className="lg msg">
      <header className="lg-head">
        <h1>Mesajele mele</h1>
        <p className="lg-lede">Ce ai trimis prin butonul „Feedback”, cu starea și răspunsul. Le vezi doar tu.</p>
      </header>
      <MyMessages />
    </article>
  );
}
