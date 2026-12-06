"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { TICKETS_CHANGED, localTickets } from "./tickets";

/**
 * „Mesajele mele” in the footer (owner, 6 December 2026), only for a browser that has sent messages: the permanent
 * way back to them once every ticket is closed and read and the feedback button carries no number. A visitor who
 * wrote nothing sees no extra link.
 */
export default function FooterMessagesLink() {
  const [has, setHas] = useState(false);
  useEffect(() => {
    const read = () => setHas(localTickets().length > 0);
    read();
    window.addEventListener(TICKETS_CHANGED, read);
    return () => window.removeEventListener(TICKETS_CHANGED, read);
  }, []);
  return has ? <li><Link href="/mesaje">Mesajele mele</Link></li> : null;
}
