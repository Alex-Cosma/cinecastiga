import FeedbackInbox from "./FeedbackInbox";
import "../oameni/oameni.css";
import "./feedback-admin.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Feedback · Administrare" };

/**
 * Feedback (owner, 6 December 2026): the visitors' messages as tickets, in a tab of their own; until then they were
 * the first half of Oameni. The list borrows Oameni's section and button rules, hence the shared class.
 */
export default function AdminFeedbackPage() {
  return <div className="admin-people admin-feedback"><FeedbackInbox /></div>;
}
