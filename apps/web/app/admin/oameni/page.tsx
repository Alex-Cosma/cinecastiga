import Accounts from "./Accounts";
import "./oameni.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Oameni · Administrare" };

/** Oameni (owner, 7 November 2026): the accounts. The visitors' messages moved to their own tab, Feedback (owner, 6 December 2026). */
export default function AdminPeoplePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  return <div className="admin-people">
    <Accounts searchParams={searchParams} />
  </div>;
}
