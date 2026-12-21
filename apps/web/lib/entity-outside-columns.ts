import { OUTSIDE_REASON_LABELS, OUTSIDE_REASONS } from "./outside-totals-words";
import type { ColumnDef, TableColumns } from "./table-filters/types";

/*
 * The filterable columns of „În afara totalurilor” on an entity's page (owner, 21 December 2026: the same table model
 * as the records above it, the reason in a column of its own). The list shares the page and the address with the
 * records table, so its parameters carry a prefix of their own (`a-`): ?a-motiv=aberrant&a-an=2024 filters this list
 * and leaves the other alone. The SQL lives in entity-outside.ts.
 */

/** The list's page in the address. */
export const OUTSIDE_PAGE_PARAM = "a-p";

const REASON_CODE = new RegExp(`^(${OUTSIDE_REASONS.join("|")})$`);

function columns(isAuth: boolean): TableColumns {
  const partner: ColumnDef = isAuth
    ? { key: "partener", kind: "pick", label: "Furnizor", chip: "furnizor", param: "a-furnizor", valuePattern: /^\d{1,16}$/ }
    : { key: "partener", kind: "pick", label: "Autoritate", chip: "autoritate", param: "a-autoritate", valuePattern: /^\d{1,16}$/ };
  return [
    { key: "data", kind: "dates", label: "Data", chip: "", param: "a-an" },
    // Only the list's own reasons: an unknown one in the address is left out, never a filter that empties the list.
    { key: "motiv", kind: "options", label: "Motiv", chip: "", param: "a-motiv", valuePattern: REASON_CODE, labels: OUTSIDE_REASON_LABELS },
    partner,
    { key: "cpv", kind: "pick", label: "Obiect (CPV)", chip: "CPV", param: "a-cpv", valuePattern: /^\d{8}-\d$/ },
    { key: "valoare", kind: "range", label: "Valoare", chip: "valoare", param: "a-valoare", unit: "lei" },
  ];
}

const AUTHORITY_COLUMNS = columns(true);
const SUPPLIER_COLUMNS = columns(false);

/** The columns of an institution's list (partners are its suppliers) or of a firm's (partners are institutions). */
export const outsideColumns = (isAuth: boolean): TableColumns => (isAuth ? AUTHORITY_COLUMNS : SUPPLIER_COLUMNS);
