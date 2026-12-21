import ValueReview from "./ValueReview";
import "../oameni/oameni.css";
import "./valori.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Valori · Administrare" };

/**
 * Valori (owner, 21 December 2026): the direct acquisitions whose value an administrator decides on, in a tab of their
 * own. The list borrows Oameni's section and button rules, hence the shared class.
 */
export default function AdminValuesPage() {
  return <div className="admin-people admin-values"><ValueReview /></div>;
}
