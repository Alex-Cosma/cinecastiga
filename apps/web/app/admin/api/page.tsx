import ApiKeys from "./ApiKeys";
import "../oameni/oameni.css";
import "./api-admin.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "API · Administrare" };

/**
 * API (owner, 9 December 2026): the keys of the public API and each key's traffic. A key is made here for a developer
 * who asked; nobody signs up alone. The page borrows Oameni's section, form and table rules, hence the shared class.
 */
export default function AdminApiPage() {
  return <div className="admin-people admin-api"><ApiKeys /></div>;
}
