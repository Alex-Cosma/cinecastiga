"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TICKETS_CHANGED, hasTickets } from "./tickets";

/**
 * „Mesajele mele” in the footer (owner, 6 December 2026), only for a browser or an account that has messages: the permanent
 * way back to them once every ticket is closed and read and the feedback button carries no number. A visitor who
 * wrote nothing sees no extra link.
 */
export default function FooterMessagesLink() {
  const [has, setHas] = useState(false);
  useEffect(() => {
    const read = () => setHas(hasTickets());
    read();
    window.addEventListener(TICKETS_CHANGED, read);
    return () => window.removeEventListener(TICKETS_CHANGED, read);
  }, []);
  return has ? <li><Link href="/mesaje">Mesajele mele</Link></li> : null;
}
