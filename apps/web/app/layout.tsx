import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { getSessionCookie } from "better-auth/cookies";
import "./fonts.css";
import "./globals.css";
import "./approved.css";
import "./guide.css";
import "@/components/ghost/ghost.css";
import "@/components/motion/chart-motion.css";
import "@/components/motion/page-transition.css";
import "@/components/motion/windows.css";
import "@/components/motion/disclosures.css";
import "@/components/motion/outline.css";
import "@/components/themed-select/themed-select.css";
import "@/components/mode/mode.css";
import "@/components/sums/sums.css";
import "@/components/mode/esential-acasa-harta.css";
import "@/components/mode/esential-cauta-domenii.css";
import "@/components/mode/esential-intreaba.css";
import "@/components/mode/esential-entitate.css";
import "@/components/mode/esential-inregistrari.css";
import "@/components/mode/esential-semnale-preturi-ghid.css";
import "@/components/mode/esential-ghid.css";
import ThemedSelect from "@/components/themed-select/ThemedSelect";
import InlineScript from "@/components/InlineScript";
import TourGate from "@/components/tour/TourGate";
import { Suspense } from "react";
import { G } from "@/components/ghost/Ghost";
import { NavPending } from "@/components/ghost/client";
import ReportProblem from "@/components/feedback/ReportProblem";
import FooterMessagesLink from "@/components/feedback/FooterMessagesLink";
import FooterAuthLink from "./FooterAuthLink";
import HeaderUserNav from "./HeaderUserNav";
import SiteNav from "./SiteNav";
import DisplayPanel from "./DisplayPanel";
import SumTab from "@/components/sums/SumTab";
import { viewModeScript } from "@/lib/view-mode";
import { sumModeScript } from "@/lib/sum-mode";
import GlobalSearch from "./GlobalSearch";
import Reveal from "./Reveal";
import MotionKit from "@/components/motion/MotionKit";
import { CoverageSummary, CoverageSummaryGhost } from "@/components/DataCoverage";
import Term from "@/components/Term";
import { JOINT_FOOTNOTE } from "@/lib/consortium";
import { SITE_DESCRIPTION, SITE_NAME, pageTitle } from "@/lib/site";

// Coverage and account state are runtime data; builds have no database.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { default: pageTitle(), template: `%s — ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  // The icons are the file conventions next to this layout (owner, 14 November 2026: variant A, the ivory question
  // mark on the forest green with the orange dot): icon.svg, favicon.ico (16/32/48) and apple-icon.png (180, full square).
};

// Stamp the saved theme before first paint so there is no flash; "system"
// leaves the attribute off and lets prefers-color-scheme decide.
const themeScript = `try{var t=localStorage.getItem("theme");if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Only whether a session cookie was sent: no lookup, no identity, no token
  // reaches the client. The navigation confirms the session after hydration.
  const sessionHint = getSessionCookie(await headers()) !== null;
  return (
    <html lang="ro" suppressHydrationWarning>
      <body>
        <InlineScript html={themeScript} />
        {/* Esențial or Complet (lib/view-mode.ts): stamped before paint, like the theme. */}
        <InlineScript html={viewModeScript} />
        {/* Sums as in SEAP or adjusted for inflation (lib/sum-mode.ts): the same kind of mark. */}
        <InlineScript html={sumModeScript} />
        <a className="d-skip-link" href="#main-content">Mergi la conținut</a>
        <header className="site-header" style={{ viewTransitionName: "site-header" }}>
          <div className="wrap">
            <Link href="/" className="brand" aria-label={SITE_NAME}>
              <span className="brand-word">cine<em>câștigă</em><b>?</b></span>
              {/* The site's mark (app/icon.svg), shown only in the phone's condensed header (SiteNav). */}
              <svg className="brand-mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#204c3c"/><path d="M22.5 23.5a9.5 9.5 0 1 1 14.6 8c-3.4 2.2-5.1 4-5.1 7.6v2.4" fill="none" stroke="#fffefa" strokeWidth="7.5" strokeLinecap="round" strokeLinejoin="round"/><circle cx="32" cy="51" r="4.8" fill="#ec9672"/></svg>
            </Link>
            <SiteNav sessionHint={sessionHint} />
            <div className="hdr-right">
              <GlobalSearch />
              {/* Esențial/Complet, the inflation adjustment and the theme, in one panel (owner, 10 December 2026). */}
              <DisplayPanel sessionHint={sessionHint} />
              <HeaderUserNav sessionHint={sessionHint} />
            </div>
          </div>
        </header>
        {/* The sign that sums are adjusted for inflation: outside the page's flow, so nothing moves (owner, 10 December 2026). */}
        <SumTab />
        <main id="main-content" tabIndex={-1}>
          <div className="wrap">{children}</div>
        </main>
        <footer className="site-footer">
          <div className="wrap">
            <div>
              <h4 className="d-footer-brand">{SITE_NAME}</h4>
              <p className="d-footer-motto">Date publice. Surse la vedere. Curiozitatea e suficientă.</p>
              {/* The sources are named once, in „Date” (owner, 19 November 2026). */}
              <p className="d-footer-note">
                Proiect deschis, necomercial.<br />Valori înregistrate, nu plăți.{" "}
                <span className="d-footer-joint">Mai mulți <span className="d-footer-keep">câștigători <Term id="consortiu" tip /></span></span>
                {/* On an entity's page the note follows the role's rule (owner, 15 December 2026); approved.css shows one. */}
                {(["supplier", "authority"] as const).map((role) => (
                  <span key={role} className="d-footer-joint" data-for={role}>{JOINT_FOOTNOTE[role].words}{" "}
                    <span className="d-footer-keep">{JOINT_FOOTNOTE[role].last} <Term tip title={JOINT_FOOTNOTE[role].title} text={JOINT_FOOTNOTE[role].text} /></span></span>
                ))}
              </p>
            </div>
            <div>
              <h4>Date</h4>
              <Suspense fallback={<CoverageSummaryGhost line={<G.Line inline w="6em" />} />}>
                <CoverageSummary />
              </Suspense>
            </div>
            <div>
              <h4>Proiect</h4>
              <ul>
                {/* Ghid, Metodologie (the same page) and Hartă are in the header (owner, 13 November 2026). */}
                <li><Link href="/?tur=1" prefetch={false}>Turul de bun venit</Link></li>
                <li><Link href="/semnale">Semnale de risc</Link></li>
                <li><Link href="/stiati-ca">Știați că</Link></li>
                {/* Who runs the site and what it holds about people (legal audit; owner, 19 November 2026): in both modes. */}
                <li><Link href="/despre">Despre și contact</Link></li>
                <li><Link href="/date-personale">Date personale</Link></li>
                <FooterMessagesLink />
                <li data-only="complet">
                  <Link href="/metodologie#citare">Cum citez</Link>
                </li>
                <li>
                  <FooterAuthLink sessionHint={sessionHint} />
                </li>
              </ul>
            </div>
          </div>
        </footer>
        <ReportProblem sessionHint={sessionHint} />
        <ThemedSelect />
        <Suspense><TourGate sessionHint={sessionHint} /></Suspense>
        <Suspense><Reveal /></Suspense>
        <MotionKit />
        <Suspense><NavPending /></Suspense>
      </body>
    </html>
  );
}
